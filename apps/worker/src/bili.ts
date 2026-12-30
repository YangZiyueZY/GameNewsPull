// B 站视频解析 + 同源流代理的核心实现（/api/bili/play、/api/bili/stream）。
// 为什么核心逻辑不直接写在入口 index.ts：模块 Worker 的入口模块里**每个导出**都会被 workerd 当作入口点
// （必须是函数或 ExportedHandler）；常量/正则等值导出会让 workerd 启动报错
// （Incorrect type for map entry 'API_TIMEOUT_MS': ...）。所以常量、类型与实现放这里，
// index.ts 只 re-export 函数（handler + 可在 node:test 直接 import 的核心函数）。
//
// 为什么需要 Worker：
//  · 用站点所有者的 B 站账号 Cookie 调 view / playurl，拿 MP4（fnval=1，720p）直链；
//  · B 站 CDN 要求 Referer: https://www.bilibili.com/ 且带浏览器 UA，<video> 不能直连；
//  · 因此由 Worker 代理转发 Range，并给同源 /api/bili/stream 链接做短时 HMAC 签名，避免被当成开放代理。
//
// 设计约束：
//  · Cookie 只在本模块内作为请求头上游使用，绝不写进响应、错误信息或日志；
//  · 不依赖 @cloudflare/workers-types / node:* 内置模块：wrangler 可直接打包，node:test 也可直接 import；
//  · 只有 /api/bili/* 经 Worker（wrangler.jsonc assets.run_worker_first），其余路径仍由静态资源直接服务。

/** 静态资源绑定（wrangler.jsonc assets.binding = ASSETS）的最小类型。 */
export interface AssetsFetcher {
  fetch(input: Request | string | URL, init?: RequestInit): Promise<Response>;
}

/** Worker 环境变量/绑定。额外绑定（如观测）不影响本类型。 */
export interface Env {
  /** B 站账号 Cookie（Worker Secret，建议用 scripts/set-cf-secret.mjs 写入）。可缺失或失效，代码会自动降级。 */
  BILIBILI_COOKIE?: string;
  /** 静态资源绑定；本地 wrangler dev 与兜底路由使用。 */
  ASSETS?: AssetsFetcher;
  /** B 站 API 中转地址（如部署在 EdgeOne Makers 的 relay；Cloudflare 出口直连 api.bilibili.com 可能 412 风控） */
  BILI_RELAY_URL?: string;
  /** 与 relay 共享的 HMAC 密钥（Worker Secret）；与 BILI_RELAY_URL 同时配置时才走中转 */
  BILI_RELAY_SECRET?: string;
}

/** 与平台无关的最小 fetch 签名，便于测试注入。 */
export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

/** 可注入依赖（测试用）。 */
export interface WorkerDeps {
  /** 默认 globalThis.fetch */
  fetch?: FetchLike;
  /** 当前时间（毫秒）；默认 Date.now */
  now?: () => number;
}

/** B 站接口与 CDN 取流都要求浏览器 UA（Chrome）。 */
export const BILI_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
/** B 站 CDN 取流必须带 Referer，否则 403。 */
export const BILI_REFERER = 'https://www.bilibili.com/';
/** bvid 格式：BV + 10 位字母数字。 */
export const BVID_RE = /^BV[0-9A-Za-z]{10}$/;
/** 签名流链接有效期（秒）：2 小时。 */
export const STREAM_TTL_SECONDS = 2 * 60 * 60;
/** 调用 B 站 view / playurl 的超时（毫秒）。 */
export const API_TIMEOUT_MS = 8000;
/** 取流「等响应头」的超时（毫秒）；拿到响应头后不再计时，避免中断长时间播放。 */
export const STREAM_CONNECT_TIMEOUT_MS = 15000;

const VIEW_API = 'https://api.bilibili.com/x/web-interface/view';
const PLAYURL_API = 'https://api.bilibili.com/x/player/playurl';
/** 已验证可用的取流参数组合：fnval=1 → MP4（720p，qn=64）。 */
const PLAYURL_FIXED_PARAMS: Record<string, string> = { qn: '64', fnval: '1', fnver: '0', fourk: '1' };
const STREAM_SIGN_CONTEXT = 'bili-stream';
const STREAM_SIGN_VERSION = 'bili-stream-v1';
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
/** 明确表示「视频不存在/不可见」的 B 站业务码。 */
const NOT_FOUND_CODES = new Set([-404, 62002, 62004, 62012]);

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function jsonResponse(status: number, body: unknown, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...extraHeaders,
    },
  });
}

/** 统一失败信封：{ ok:false, error:{ code, message } }。message 永不包含 Cookie / 上游原始响应。 */
function errorResponse(status: number, code: string, message: string, extraHeaders: Record<string, string> = {}): Response {
  return jsonResponse(status, { ok: false, error: { code, message } }, extraHeaders);
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlEncode(value: string): string {
  return bytesToBase64Url(textEncoder.encode(value));
}

function base64UrlDecode(token: string): string | null {
  if (!token || !BASE64URL_RE.test(token) || token.length % 4 === 1) return null;
  const padded = token.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (token.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return textDecoder.decode(bytes);
  } catch {
    return null;
  }
}

/** 只允许无凭证的 https 地址作为上游（防止签名链接被用来探测内网/明文地址）。 */
function isHttpsUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && parsed.username === '' && parsed.password === '';
  } catch {
    return false;
  }
}

/** 签名密钥：SHA-256('bili-stream|' + (cookie || 'anon'))，再作为 HMAC-SHA256 的 key。Cookie 本身不出现在签名里。 */
async function deriveStreamKey(cookie: string): Promise<CryptoKey> {
  const material = STREAM_SIGN_CONTEXT + '|' + (cookie.length > 0 ? cookie : 'anon');
  const digest = await crypto.subtle.digest('SHA-256', textEncoder.encode(material));
  return crypto.subtle.importKey('raw', digest, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
}

async function hmacSha256Hex(key: CryptoKey, payload: string): Promise<string> {
  const signature = await crypto.subtle.sign('HMAC', key, textEncoder.encode(payload));
  let hex = '';
  for (const byte of new Uint8Array(signature)) hex += byte.toString(16).padStart(2, '0');
  return hex;
}

/** 常量时间比较（长度不同直接失败）。 */
function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** 被签名的规范串：版本 + 过期时间 + 主地址 + 各备用地址（每项一行）。 */
function streamSignaturePayload(exp: number, url: string, backups: string[]): string {
  return [STREAM_SIGN_VERSION, String(exp), url, ...backups].join('\n');
}

export interface StreamLinkOptions {
  /** 主播放地址（https） */
  url: string;
  /** 备用地址（https），按顺序尝试 */
  backups?: string[];
  /** 过期时间（Unix 秒） */
  exp: number;
  /** 当前 Worker 的 BILIBILI_COOKIE（派生签名密钥；缺失时用 anon） */
  cookie?: string;
}

/**
 * 生成同源签名流链接：/api/bili/stream?u=<base64url>&bk=<base64url,逗号分隔>&exp=<unix秒>&sig=<hex>。
 * 链接只暴露 CDN 地址与过期时间，不包含 Cookie。
 */
export async function buildStreamPath(options: StreamLinkOptions): Promise<string> {
  const key = await deriveStreamKey(options.cookie ?? '');
  const backups = options.backups ?? [];
  const signature = await hmacSha256Hex(key, streamSignaturePayload(options.exp, options.url, backups));
  const params = new URLSearchParams();
  params.set('u', base64UrlEncode(options.url));
  if (backups.length > 0) params.set('bk', backups.map((backup) => base64UrlEncode(backup)).join(','));
  params.set('exp', String(options.exp));
  params.set('sig', signature);
  return '/api/bili/stream?' + params.toString();
}

interface BiliApiResult {
  /** 是否拿到了 JSON 响应（无论业务 code 是否为 0） */
  gotJson: boolean;
  /** 网络异常 / HTTP 非 2xx / JSON 解析失败 */
  failure?: 'network' | 'http' | 'parse';
  httpStatus?: number;
  code?: number;
  data?: Record<string, unknown>;
}

/** B 站 API 中转（HMAC 签名协议）：把目标 URL 与时间戳签名后交给 relay 代取（relay 代码见 EdgeOne Makers 等）。 */
const RELAY_PATH = '/api/relay';
const RELAY_HOSTS = new Set(['api.bilibili.com', 'passport.bilibili.com', 'comment.bilibili.com', 'b23.tv', 'bili2233.cn', 'www.bilibili.com']);
interface RelayConfig { url: string; secret: string }

function relayConfigOf(env: Env): RelayConfig | null {
  const url = (env.BILI_RELAY_URL ?? '').trim().replace(/\/+$/, '');
  const secret = (env.BILI_RELAY_SECRET ?? '').trim();
  if (!url || !secret) return null;
  return { url, secret };
}

function isRelayHost(target: string): boolean {
  try {
    const parsed = new URL(target);
    return parsed.protocol === 'https:' && RELAY_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/** relay 的共享密钥是普通字符串（hex），按原样作为 HMAC key 签名。 */
async function hmacSha256HexText(secret: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', textEncoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, textEncoder.encode(payload));
  let hex = '';
  for (const byte of new Uint8Array(signature)) hex += byte.toString(16).padStart(2, '0');
  return hex;
}

/** 走 relay 的签名 GET（x-bili-target / x-bili-ts / x-bili-sig + 透传 UA/Referer/Cookie）。 */
async function fetchViaRelay(fetchFn: FetchLike, relay: RelayConfig, target: string, cookie: string): Promise<Response> {
  const ts = String(Date.now());
  const sig = await hmacSha256HexText(relay.secret, ts + '\n' + target);
  const headers: Record<string, string> = {
    'x-bili-target': target,
    'x-bili-ts': ts,
    'x-bili-sig': sig,
    'x-bili-ua': BILI_USER_AGENT,
    'x-bili-referer': BILI_REFERER,
    'x-bili-accept': 'application/json, text/plain, */*',
    'x-bili-accept-language': 'zh-CN,zh;q=0.9',
  };
  if (cookie.length > 0) headers['x-bili-cookie'] = cookie;
  return fetchFn(relay.url + RELAY_PATH, { method: 'GET', headers, signal: AbortSignal.timeout(API_TIMEOUT_MS) });
}

/** 调用 B 站 JSON 接口；任何异常都折叠成结果对象，不向调用方抛出（避免把请求头带进错误信息）。
 *  配置了 relay 时优先走中转（规避出口 IP 被 B 站 412 风控），中转失败再回退直连。 */
async function callBiliApi(
  fetchFn: FetchLike,
  endpoint: string,
  params: Record<string, string>,
  cookie: string,
  relay: RelayConfig | null = null,
): Promise<BiliApiResult> {
  const url = new URL(endpoint);
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
  const headers: Record<string, string> = {
    'User-Agent': BILI_USER_AGENT,
    Referer: BILI_REFERER,
    Accept: 'application/json, text/plain, */*',
  };
  if (cookie.length > 0) headers.Cookie = cookie;
  let response: Response;
  try {
    if (relay && isRelayHost(url.toString())) {
      response = await fetchViaRelay(fetchFn, relay, url.toString(), cookie);
      if (!response.ok) {
        try { await response.body?.cancel(); } catch { /* ignore */ }
        response = await fetchFn(url.toString(), { method: 'GET', headers, signal: AbortSignal.timeout(API_TIMEOUT_MS) });
      }
    } else {
      response = await fetchFn(url.toString(), { method: 'GET', headers, signal: AbortSignal.timeout(API_TIMEOUT_MS) });
    }
  } catch {
    return { gotJson: false, failure: 'network' };
  }
  if (!response.ok) {
    try {
      await response.body?.cancel();
    } catch {
      // 忽略取消失败，不影响后续重试/报错
    }
    return { gotJson: false, failure: 'http', httpStatus: response.status };
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return { gotJson: false, failure: 'parse' };
  }
  if (!isRecord(body)) return { gotJson: false, failure: 'parse' };
  const rawCode = typeof body.code === 'number' ? body.code : Number(body.code);
  return {
    gotJson: true,
    code: Number.isFinite(rawCode) ? rawCode : undefined,
    data: isRecord(body.data) ? body.data : undefined,
  };
}

interface ViewInfo {
  cid: number;
  aid: number;
  title: string;
  duration: number;
}

type ViewFailureKind = 'network' | 'not_found' | 'cookie' | 'other';
type ViewOutcome = { ok: true; info: ViewInfo } | { ok: false; kind: ViewFailureKind; code?: number };

function classifyViewFailure(result: BiliApiResult | null): Extract<ViewOutcome, { ok: false }> {
  if (!result || result.failure === 'network') return { ok: false, kind: 'network' };
  const code = result.gotJson ? result.code : undefined;
  if (code !== undefined) {
    if (NOT_FOUND_CODES.has(code)) return { ok: false, kind: 'not_found', code };
    if (code === -101 || code === -352) return { ok: false, kind: 'cookie', code };
  }
  return { ok: false, kind: 'other', code };
}

/** 取视频元信息；带 Cookie 失败（非网络错误）时自动去掉 Cookie 再试一次。 */
async function fetchViewInfo(fetchFn: FetchLike, bvid: string, cookie: string, relay: RelayConfig | null = null): Promise<ViewOutcome> {
  const attempts = cookie.length > 0 ? [cookie, ''] : [''];
  let last: BiliApiResult | null = null;
  for (const attemptCookie of attempts) {
    const result = await callBiliApi(fetchFn, VIEW_API, { bvid }, attemptCookie, relay);
    last = result;
    if (result.gotJson && result.code === 0 && result.data) {
      const cid = Number(result.data.cid);
      if (Number.isFinite(cid) && cid > 0) {
        const aid = Number(result.data.aid);
        const duration = Number(result.data.duration);
        return {
          ok: true,
          info: {
            cid: Math.trunc(cid),
            aid: Number.isFinite(aid) ? Math.trunc(aid) : 0,
            title: typeof result.data.title === 'string' ? result.data.title : '',
            duration: Number.isFinite(duration) ? duration : 0,
          },
        };
      }
    }
    // 网络异常或明确「稿件不存在」不再换无 Cookie 重试；登录类/风控/HTTP 异常继续尝试匿名
    if (result.failure === 'network') break;
    if (result.gotJson && result.code !== undefined && NOT_FOUND_CODES.has(result.code)) break;
  }
  return classifyViewFailure(last);
}

function viewErrorResponse(view: Extract<ViewOutcome, { ok: false }>): Response {
  switch (view.kind) {
    case 'not_found':
      return errorResponse(404, 'video_not_found', '视频不存在或不可见');
    case 'cookie':
      return errorResponse(502, 'bili_cookie_invalid', 'B 站登录态不可用（Cookie 缺失或已失效）');
    case 'network':
      return errorResponse(502, 'bili_upstream_failed', '无法连接 B 站接口，请稍后再试');
    default:
      return errorResponse(
        502,
        'bili_view_failed',
        view.code !== undefined ? 'B 站视频信息接口异常（code=' + view.code + '）' : 'B 站视频信息接口异常',
      );
  }
}

interface StreamSource {
  url: string;
  backups: string[];
  quality: number;
  format: string;
}

type PlayFailureKind = 'network' | 'http' | 'cookie' | 'risk' | 'not_found' | 'no_stream' | 'other';
type PlayOutcome = { ok: true; source: StreamSource } | { ok: false; kind: PlayFailureKind; code?: number };

/** 从 playurl 的 durl 条目里挑出 https 主地址与备用地址；主地址不可用则把第一个备用提升为主地址。 */
function pickStreamUrls(entry: unknown): { url: string; backups: string[] } | null {
  if (!isRecord(entry)) return null;
  const primary = isHttpsUrl(entry.url) ? entry.url : null;
  const rawBackups = Array.isArray(entry.backup_url) ? entry.backup_url : [];
  const backups: string[] = [];
  for (const raw of rawBackups) {
    if (isHttpsUrl(raw) && raw !== primary && !backups.includes(raw)) backups.push(raw);
  }
  if (primary) return { url: primary, backups };
  if (backups.length > 0) return { url: backups[0], backups: backups.slice(1) };
  return null;
}

function parsePlayurlResult(result: BiliApiResult): PlayOutcome {
  if (result.failure === 'network') return { ok: false, kind: 'network' };
  if (!result.gotJson) return { ok: false, kind: 'http' };
  if (result.code !== 0) {
    const code = result.code;
    if (code === -101 || code === -352) return { ok: false, kind: 'cookie', code };
    if (code === -412) return { ok: false, kind: 'risk', code };
    if (code !== undefined && NOT_FOUND_CODES.has(code)) return { ok: false, kind: 'not_found', code };
    return { ok: false, kind: 'other', code };
  }
  const data = result.data;
  const durl = data && Array.isArray(data.durl) ? data.durl : [];
  let picked: { url: string; backups: string[] } | null = null;
  for (const entry of durl) {
    picked = pickStreamUrls(entry);
    if (picked) break;
  }
  if (!picked) return { ok: false, kind: 'no_stream' };
  const quality = data && typeof data.quality === 'number' ? data.quality : 0;
  const format = data && typeof data.format === 'string' ? data.format : '';
  return { ok: true, source: { url: picked.url, backups: picked.backups, quality, format } };
}

/** 取播放流；带 Cookie 无 durl / 返回登录类或风控类错误 / HTTP 异常时，去掉 Cookie 再试一次（匿名可用的低清流）。 */
async function fetchPlaySource(fetchFn: FetchLike, bvid: string, cid: number, cookie: string, relay: RelayConfig | null = null): Promise<PlayOutcome> {
  const params: Record<string, string> = { bvid, cid: String(cid), ...PLAYURL_FIXED_PARAMS };
  const first = parsePlayurlResult(await callBiliApi(fetchFn, PLAYURL_API, params, cookie, relay));
  if (first.ok) return first;
  if (cookie.length > 0 && first.kind !== 'network') {
    return parsePlayurlResult(await callBiliApi(fetchFn, PLAYURL_API, params, '', relay));
  }
  return first;
}

function playurlErrorResponse(outcome: Extract<PlayOutcome, { ok: false }>): Response {
  switch (outcome.kind) {
    case 'not_found':
      return errorResponse(404, 'video_not_found', '视频不存在或不可见');
    case 'cookie':
      return errorResponse(502, 'bili_cookie_invalid', 'B 站登录态不可用（Cookie 缺失或已失效），且匿名请求被拒绝');
    case 'risk':
      return errorResponse(502, 'bili_risk_control', 'B 站接口触发风控，请稍后再试');
    case 'no_stream':
      return errorResponse(502, 'bili_no_stream', 'B 站未返回可播放的视频流');
    case 'network':
      return errorResponse(502, 'bili_upstream_failed', '无法连接 B 站接口，请稍后再试');
    default:
      return errorResponse(
        502,
        'bili_playurl_failed',
        outcome.code !== undefined ? 'B 站取流接口异常（code=' + outcome.code + '）' : 'B 站取流接口异常',
      );
  }
}

async function handlePlay(request: Request, url: URL, env: Env, deps: WorkerDeps): Promise<Response> {
  if (request.method !== 'GET') {
    return errorResponse(405, 'method_not_allowed', '仅支持 GET', { Allow: 'GET' });
  }
  const bvid = (url.searchParams.get('bvid') ?? '').trim();
  if (!BVID_RE.test(bvid)) {
    return errorResponse(400, 'invalid_bvid', 'bvid 参数格式不正确（应为 BV + 10 位字母数字）');
  }
  const cookie = (env.BILIBILI_COOKIE ?? '').trim();
  const relay = relayConfigOf(env);
  const fetchFn: FetchLike = deps.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const nowMs = deps.now ? deps.now() : Date.now();

  const view = await fetchViewInfo(fetchFn, bvid, cookie, relay);
  if (!view.ok) return viewErrorResponse(view);

  const play = await fetchPlaySource(fetchFn, bvid, view.info.cid, cookie, relay);
  if (!play.ok) return playurlErrorResponse(play);

  const exp = Math.floor(nowMs / 1000) + STREAM_TTL_SECONDS;
  const stream = await buildStreamPath({
    url: play.source.url,
    backups: play.source.backups,
    exp,
    cookie,
  });
  return jsonResponse(200, {
    ok: true,
    bvid,
    cid: view.info.cid,
    aid: view.info.aid,
    title: view.info.title,
    duration: view.info.duration,
    quality: play.source.quality,
    format: play.source.format,
    stream,
    expires_at: new Date(exp * 1000).toISOString(),
  });
}

/** 等响应头超时：拿到响应头就 clearTimeout，避免长视频流在播放中途被 abort。 */
async function fetchWithConnectTimeout(
  fetchFn: FetchLike,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchFn(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

const STREAM_PASSTHROUGH_HEADERS = ['content-type', 'content-length', 'content-range', 'accept-ranges'] as const;
const STREAM_CORS_HEADERS: Record<string, string> = { 'Access-Control-Allow-Origin': '*' };

async function handleStream(request: Request, url: URL, env: Env, deps: WorkerDeps): Promise<Response> {
  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        ...STREAM_CORS_HEADERS,
        'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
        'Access-Control-Allow-Headers': 'Range, Content-Type',
        'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges, Content-Type',
        'Access-Control-Max-Age': '86400',
      },
    });
  }
  const isHead = request.method === 'HEAD';
  const fail = (status: number, code: string, message: string): Response => {
    const full = errorResponse(status, code, message, STREAM_CORS_HEADERS);
    return isHead ? new Response(null, { status: full.status, headers: full.headers }) : full;
  };
  if (request.method !== 'GET' && !isHead) {
    return fail(405, 'method_not_allowed', '仅支持 GET / HEAD / OPTIONS');
  }

  const uToken = url.searchParams.get('u') ?? '';
  const bkParam = url.searchParams.get('bk') ?? '';
  const expRaw = url.searchParams.get('exp') ?? '';
  const sig = url.searchParams.get('sig') ?? '';
  const exp = /^[0-9]{1,12}$/.test(expRaw) ? Number(expRaw) : Number.NaN;
  if (uToken.length === 0 || !Number.isSafeInteger(exp) || !SHA256_HEX_RE.test(sig)) {
    return fail(403, 'bad_link', '流链接参数不完整或已损坏');
  }
  const primary = base64UrlDecode(uToken);
  if (primary === null) return fail(403, 'bad_link', '流链接参数不完整或已损坏');
  const backups: string[] = [];
  for (const token of bkParam.length > 0 ? bkParam.split(',') : []) {
    const trimmed = token.trim();
    if (trimmed.length === 0) continue;
    const decoded = base64UrlDecode(trimmed);
    if (decoded === null) return fail(403, 'bad_link', '流链接参数不完整或已损坏');
    backups.push(decoded);
  }

  // 1) 验签（HMAC-SHA256；密钥由 BILIBILI_COOKIE 派生）
  const key = await deriveStreamKey((env.BILIBILI_COOKIE ?? '').trim());
  const expected = await hmacSha256Hex(key, streamSignaturePayload(exp, primary, backups));
  if (!timingSafeEqualHex(expected, sig)) return fail(403, 'bad_signature', '流链接签名校验失败');

  // 2) 过期时间
  const nowMs = deps.now ? deps.now() : Date.now();
  if (Math.floor(nowMs / 1000) >= exp) return fail(403, 'link_expired', '流链接已过期，请重新获取');

  // 3) 上游地址只允许 https
  if (!isHttpsUrl(primary) || !backups.every((backup) => isHttpsUrl(backup))) {
    return fail(403, 'bad_upstream', '流地址必须是 https 链接');
  }
  const candidates = [primary, ...backups];

  const range = request.headers.get('Range');
  const fetchFn: FetchLike = deps.fetch ?? ((input, init) => globalThis.fetch(input, init));
  let lastUpstreamStatus: number | null = null;
  for (const target of candidates) {
    const headers: Record<string, string> = {
      'User-Agent': BILI_USER_AGENT,
      Referer: BILI_REFERER,
      Accept: '*/*',
    };
    if (range) headers.Range = range;
    let upstream: Response;
    try {
      upstream = await fetchWithConnectTimeout(
        fetchFn,
        target,
        { method: isHead ? 'HEAD' : 'GET', headers },
        STREAM_CONNECT_TIMEOUT_MS,
      );
    } catch {
      lastUpstreamStatus = null;
      continue;
    }
    if (upstream.status !== 200 && upstream.status !== 206) {
      lastUpstreamStatus = upstream.status;
      try {
        await upstream.body?.cancel();
      } catch {
        // 忽略取消失败
      }
      continue;
    }
    const outHeaders = new Headers();
    for (const name of STREAM_PASSTHROUGH_HEADERS) {
      const value = upstream.headers.get(name);
      if (value !== null) outHeaders.set(name, value);
    }
    outHeaders.set('Cache-Control', 'public, max-age=3600');
    outHeaders.set('Access-Control-Allow-Origin', '*');
    outHeaders.set('X-Content-Type-Options', 'nosniff');
    return new Response(isHead ? null : upstream.body, { status: upstream.status, headers: outHeaders });
  }
  const detail = lastUpstreamStatus !== null ? '（上游状态 ' + lastUpstreamStatus + '）' : '';
  return fail(502, 'upstream_failed', '视频流暂时不可用，请稍后重试' + detail);
}

/**
 * 全部路由入口。
 *  /api/bili/play    → handlePlay
 *  /api/bili/stream  → handleStream
 *  其他 /api/bili/*  → 404 JSON
 *  其余路径          → env.ASSETS.fetch(request)（没有 ASSETS 时纯 404）
 */
export async function handleRequest(request: Request, env: Env, deps: WorkerDeps = {}): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname === '/api/bili/play') {
    // 允许第三方博客（如 ZZZBlog）跨域调用解析接口拿签名流地址；Cookie 仅在 Worker 内使用，绝不外泄。
    // /api/bili/play 只读 GET、无凭证依赖，CORS 放行 * 安全；流接口本身已有 Access-Control-Allow-Origin: *。
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          ...STREAM_CORS_HEADERS,
          'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type',
          'Access-Control-Max-Age': '86400',
        },
      });
    }
    const res = await handlePlay(request, url, env, deps);
    const headers = new Headers(res.headers);
    for (const [k, v] of Object.entries(STREAM_CORS_HEADERS)) headers.set(k, v);
    return new Response(res.body, { status: res.status, headers });
  }
  if (url.pathname === '/api/bili/stream') return handleStream(request, url, env, deps);
  if (url.pathname.startsWith('/api/bili/')) {
    return errorResponse(404, 'not_found', '未知的 /api/bili 接口');
  }
  if (env.ASSETS && typeof env.ASSETS.fetch === 'function') {
    return env.ASSETS.fetch(request);
  }
  return new Response('Not Found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
}
