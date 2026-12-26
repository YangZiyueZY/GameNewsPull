// 嵌入用静态 API v1 构建器（决策 q11/q12）：把 feed.json 投影成第三方可直接 fetch 的只读 JSON 端点。
// 设计：
// 1) buildApiBundle() 是纯函数：只把 feed 投影成内存文件表（不读盘、不写盘、不联网），离线可测；
// 2) writeApiBundle() 只负责落盘，rootDir 由调用方给（通常是 docs/api/v1），模块不关心部署位置；
// 3) 所有列表端点共用同一信封（api_version/generated_at/cdn/count/items），index.json 自描述，
//    列出每个端点的地址、条数与更新时刻，嵌入方只需认识一个入口；
// 4) 站点托管于 Cloudflare Workers，API 与图片跟站点同源：所有地址字段输出站点基址
//    （默认根相对 /api/v1、/img；设置 SITE_BASE_URL 时为站点绝对地址），绝不输出第三方 CDN / GitHub 直链；
// 5) 新闻图片对象化为 { url, fallback, local }：*_fallback 兼容保留且与 url 相同，*_local 相对 docs 根；
//    缺 *_fallback / *_local 时保持 null，绝不猜测；
// 6) 游戏/影像的图片字段若还是站内相对路径（或旧版 GitHub/CDN 地址），这里补成站点地址，
//    保证第三方嵌入方拿到的地址不指向 GitHub。
import fs from 'node:fs';
import path from 'node:path';
import { SITE } from '../../config/site.ts';
import { docsRel, repoRel, siteUrl } from '../utils/cdn.ts';

export const API_VERSION = 'v1';
// 与 feed 的 schema_version 对齐：v4 引入 generated_at_utc / 卡池 confidence / 图片三地址
export const API_SCHEMA_VERSION = 4;
/** news/latest.json 只保留最新 N 条（契约 §5） */
export const LATEST_NEWS_LIMIT = 50;

const TZ_OFFSET = 8 * 3_600_000;   // Asia/Shanghai，无夏令时
/** API 在站点上的公开路径：docs/api/v1 → api/v1（docs 是站点根） */
const API_PUBLIC_DIR = docsRel(SITE.apiDir).replace(/\/+$/, '');
/** 站内图片在站点上的公开路径（docs/img → img） */
const IMAGE_PUBLIC_DIR = 'img';

export interface ApiImageRef {
  url: string;
  fallback: string | null;
  local: string | null;
}

export interface ApiCdn {
  /** 站内图片根：站点同源 /img（设置 SITE_BASE_URL 时为站点绝对地址） */
  images: string;
  /** 本 API 目录的站点根：/api/v1（设置 SITE_BASE_URL 时为站点绝对地址） */
  api: string;
}

export interface ApiNewsItem {
  id: string;
  game_key: string;
  game_name: string;
  title: string;
  summary: string;
  url: string;
  published_at: string;
  type: string;
  images: ApiImageRef[];
  cover: ApiImageRef | null;
}

/** 图片使用位置：同一张图可能被游戏图标、影像封面、资讯正文多处引用 */
export interface ApiImageUsage {
  type: 'game' | 'media' | 'news';
  /** 游戏 key / 影像 id / 资讯 id */
  id: string;
  /** 可读标题（资讯与影像有，游戏为 null） */
  title: string | null;
}

/** images.json 的一条：站点渲染用到的静态图片 + 三地址 + 使用位置 */
export interface ApiImageRecord {
  /** 主地址（站点地址 /img/... 或站点绝对地址；未本地化时为原始外链） */
  url: string;
  /** 兼容保留的回退地址：与主地址相同；旧版数据里如果存在会同步归一化；无则为 null */
  fallback: string | null;
  /** 站内相对路径（img/xxx.jpg），未本地化则为 null */
  local: string | null;
  /** 用途：游戏图标 / 版本前瞻图 / 影像封面 / 资讯图 / 资讯封面 */
  kind: 'game_icon' | 'game_preview' | 'media_poster' | 'news_image' | 'news_cover';
  game_key: string | null;
  game_name: string | null;
  /** 该图在站点中出现的位置（去重后按 type+id 排序） */
  usages: ApiImageUsage[];
}

/** 生日按游戏聚合的一段（只为有生日的游戏生成，避免端点里全是空数组） */
export interface ApiGameBirthdays {
  game_key: string;
  game_name: string;
  count: number;
  birthdays: any[];
}

export interface ApiEnvelope<T> {
  api_version: typeof API_VERSION;
  schema_version: number;
  generated_at: string;
  generated_at_utc: string;
  count: number;
  cdn: ApiCdn;
  items: T[];
}

export interface ApiEndpointMeta {
  /** API 目录内的相对路径，如 news/latest.json */
  path: string;
  /** 端点地址：站点基址 + 路径（/api/v1/... 或 SITE_BASE_URL 绝对地址） */
  url: string;
  /** 兼容保留的旧字段名：与 url 相同（不再指向 raw.githubusercontent 等 GitHub 地址） */
  raw_url: string;
  description: string;
  /** 端点条数；不适用的端点（index / feed 镜像）为 null */
  count: number | null;
  updated_at: string;
}

export interface ApiIndex {
  api_version: typeof API_VERSION;
  schema_version: number;
  generated_at: string;
  generated_at_utc: string;
  counts: { games: number; news: number; media: number; images: number };
  endpoints: ApiEndpointMeta[];
  cdn: ApiCdn;
  note: string;
  rate_limit_note: string;
}

export interface ApiFile {
  /** API 目录内的相对路径，统一用 / 分隔 */
  path: string;
  body: string;
}

export interface ApiBundle {
  files: ApiFile[];
}

export interface BuildApiOptions {
  /** feed.generated_at 缺失/非法时的兜底时间（epoch ms），便于测试复现 */
  now?: number;
}

interface GeneratedMeta {
  generated_at: string;
  generated_at_utc: string;
  cdn: ApiCdn;
}

// ——————————————————————————— 小工具 ———————————————————————————

const pad2 = (n: number): string => String(n).padStart(2, '0');

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

function parseMs(value: unknown): number | null {
  if (typeof value !== 'string' || !value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/** epoch ms → 'YYYY-MM-DDTHH:mm:ss+08:00'（显式 +8 构造，不依赖进程时区）
 *  注：契约 §1 计划把它收到 utils/datetime.ts 的 toCstIso；该文件正在并行扩展，
 *  落地后可删掉本函数直接引用，行为保持一致。 */
function toCstIso(ms: number): string {
  const d = new Date(ms + TZ_OFFSET);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}T` +
    `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}+08:00`;
}

/** 站内资源 → 站点地址（根相对 /img/... 或 SITE_BASE_URL 绝对地址）；
 *  旧版 GitHub/CDN 地址归一到站点地址；外部链接（B 站等）与 data:/blob: 原样返回。 */
function siteAsset(url: unknown): string | null {
  const v = str(url);
  if (!v) return null;
  if (/^(data|blob):/i.test(v)) return v;
  const rel = repoRel(v);
  return rel ? siteUrl(rel) : v;
}

/** 站内资源 → 相对 docs 根的路径（img/xxx.jpg）；外部链接 / data: 返回 null */
function localAsset(url: unknown): string | null {
  const v = str(url);
  if (!v || /^(data|blob):/i.test(v)) return null;
  return repoRel(v);
}

function envelopeHead(meta: GeneratedMeta, count: number): Omit<ApiEnvelope<never>, 'items'> {
  return {
    api_version: API_VERSION,
    schema_version: API_SCHEMA_VERSION,
    generated_at: meta.generated_at,
    generated_at_utc: meta.generated_at_utc,
    count,
    cdn: meta.cdn,
  };
}

function envelope<T>(items: T[], meta: GeneratedMeta): ApiEnvelope<T> {
  return { ...envelopeHead(meta, items.length), items };
}

function endpointMeta(p: string, description: string, count: number | null, updatedAt: string): ApiEndpointMeta {
  const publicPath = `${API_PUBLIC_DIR}/${p.replace(/^\//, '')}`;
  const url = siteUrl(publicPath);
  return { path: p, url, raw_url: url, description, count, updated_at: updatedAt };
}

// ——————————————————————————— 投影 ———————————————————————————

/** 新闻图片数组：主串来自 images，回退/本地按下标对齐 images_fallback / images_local */
function imageRefs(item: any): ApiImageRef[] {
  const main: unknown[] = Array.isArray(item?.images) ? item.images : [];
  const fallback: unknown[] = Array.isArray(item?.images_fallback) ? item.images_fallback : [];
  const local: unknown[] = Array.isArray(item?.images_local) ? item.images_local : [];
  const total = Math.max(main.length, fallback.length, local.length);
  const out: ApiImageRef[] = [];
  for (let i = 0; i < total; i++) {
    const rawFb = str(fallback[i]);
    const rawLc = str(local[i]);
    // 缺主串时退到回退/本地串，统一成站点地址；仍不编造地址
    const url = siteAsset(main[i]) ?? siteAsset(rawFb) ?? siteAsset(rawLc);
    if (!url) continue;
    out.push({ url, fallback: siteAsset(rawFb), local: localAsset(rawLc) });
  }
  return out;
}

/** 封面：与 images 同结构（单个对象），无封面时为 null（前端按空处理，不塞占位图） */
function coverRef(item: any): ApiImageRef | null {
  const url = siteAsset(item?.cover);
  if (!url) return null;
  return { url, fallback: siteAsset(item?.cover_fallback), local: localAsset(item?.cover_local) };
}

function toNewsItem(item: any): ApiNewsItem {
  return {
    id: String(item?.id ?? ''),
    game_key: String(item?.game_key ?? ''),
    game_name: String(item?.game_name ?? ''),
    title: String(item?.title ?? ''),
    summary: String(item?.summary ?? ''),
    url: String(item?.url ?? ''),
    published_at: String(item?.published_at ?? ''),
    type: String(item?.type ?? 'dynamic'),
    images: imageRefs(item),
    cover: coverRef(item),
  };
}

/** 按发布时间倒序（非法时间当 0，稳定排序保留输入次序） */
function byPublishedDesc(a: ApiNewsItem, b: ApiNewsItem): number {
  return (parseMs(b.published_at) ?? 0) - (parseMs(a.published_at) ?? 0);
}

/** 游戏对象：图片三件套统一成站点地址 / 本地相对路径，其余（含 up_banners 的 confidence/sources）原样透出 */
function projectGame(game: any): any {
  const preview = Array.isArray(game?.preview_images) ? game.preview_images : [];
  const out: any = {
    ...game,
    icon_url: siteAsset(game?.icon_url),
    preview_images: preview.map(siteAsset).filter((u: string | null): u is string => !!u),
  };
  if (game && 'icon_url_fallback' in game) out.icon_url_fallback = siteAsset(game.icon_url_fallback);
  if (game && 'icon_url_local' in game) out.icon_url_local = localAsset(game.icon_url_local);
  if (Array.isArray(game?.preview_images_fallback)) {
    out.preview_images_fallback = game.preview_images_fallback.map(siteAsset);
  }
  if (Array.isArray(game?.preview_images_local)) {
    out.preview_images_local = game.preview_images_local.map(localAsset);
  }
  return out;
}

/** 影像条目：封面三件套同样归一到站点地址 / 本地相对路径，其它字段不动 */
function projectMediaItem(item: any): any {
  const out: any = { ...item, poster_url: siteAsset(item?.poster_url) };
  if (item && 'poster_url_fallback' in item) out.poster_url_fallback = siteAsset(item.poster_url_fallback);
  if (item && 'poster_url_local' in item) out.poster_url_local = localAsset(item.poster_url_local);
  return out;
}

const IMAGE_KIND_ORDER: Record<ApiImageRecord['kind'], number> = {
  game_icon: 0,
  game_preview: 1,
  media_poster: 2,
  news_image: 3,
  news_cover: 4,
};

/** 取数组第 i 项并清洗成字符串（图片回退/本地地址按下标与主地址对齐） */
function at(arr: unknown, i: number): string | null {
  return Array.isArray(arr) ? str(arr[i]) : null;
}

/** 图片索引收集器：按 url 去重，合并同一张图的多处使用位置 */
function imageCollector() {
  const map = new Map<string, ApiImageRecord>();
  const push = (
    ref: { url?: unknown; fallback?: unknown; local?: unknown } | null | undefined,
    kind: ApiImageRecord['kind'],
    gameKey: string | null,
    gameName: string | null,
    usage: ApiImageUsage,
  ): void => {
    const url = str(ref?.url);
    if (!url) return;   // 没有主地址就不进索引，绝不凭空造图
    let rec = map.get(url);
    if (!rec) {
      rec = {
        url,
        fallback: str(ref?.fallback),
        local: str(ref?.local),
        kind,
        game_key: gameKey,
        game_name: gameName,
        usages: [],
      };
      map.set(url, rec);
    } else {
      // 同一地址被多处引用时，回退/本地地址取第一个非空值（三地址由同一上游写入，必然一致）
      rec.fallback = rec.fallback ?? str(ref?.fallback);
      rec.local = rec.local ?? str(ref?.local);
    }
    if (!rec.usages.some((u) => u.type === usage.type && u.id === usage.id)) rec.usages.push(usage);
  };
  const list = (): ApiImageRecord[] => [...map.values()]
    .map((rec) => ({ ...rec, usages: rec.usages.sort((a, b) => a.type.localeCompare(b.type) || a.id.localeCompare(b.id)) }))
    .sort((a, b) => IMAGE_KIND_ORDER[a.kind] - IMAGE_KIND_ORDER[b.kind]
      || String(a.game_key ?? '').localeCompare(String(b.game_key ?? ''))
      || a.url.localeCompare(b.url));
  return { push, list };
}

/** 站点渲染用到的全部图片：游戏图标 / 版本前瞻图 / 影像封面 / 资讯图与封面 */
function collectImages(games: any[], news: ApiNewsItem[], media: any[]): ApiImageRecord[] {
  const c = imageCollector();
  for (const g of games) {
    const key = str(g?.key);
    const name = str(g?.game_name);
    if (!key) continue;
    c.push(
      { url: g?.icon_url, fallback: g?.icon_url_fallback, local: g?.icon_url_local },
      'game_icon', key, name, { type: 'game', id: key, title: name },
    );
    const preview = Array.isArray(g?.preview_images) ? g.preview_images : [];
    for (let i = 0; i < preview.length; i++) {
      c.push(
        { url: preview[i], fallback: at(g?.preview_images_fallback, i), local: at(g?.preview_images_local, i) },
        'game_preview', key, name, { type: 'game', id: key, title: name },
      );
    }
  }
  for (const m of media) {
    const id = str(m?.id);
    if (!id) continue;
    const usage: ApiImageUsage = { type: 'media', id, title: str(m?.title) };
    c.push(
      { url: m?.poster_url, fallback: m?.poster_url_fallback, local: m?.poster_url_local },
      'media_poster', str(m?.game_key), str(m?.game_name), usage,
    );
  }
  for (const n of news) {
    const usage: ApiImageUsage = { type: 'news', id: n.id, title: n.title };
    for (const img of n.images) c.push(img, 'news_image', n.game_key || null, n.game_name || null, usage);
    if (n.cover) c.push(n.cover, 'news_cover', n.game_key || null, n.game_name || null, usage);
  }
  return c.list();
}

/** 生日按游戏聚合：只为确实有生日的游戏出条目（前端隐藏空块，端点也不留噪音） */
function groupBirthdays(games: any[]): ApiGameBirthdays[] {
  const out: ApiGameBirthdays[] = [];
  for (const g of games) {
    const list = Array.isArray(g?.birthdays) ? g.birthdays : [];
    if (!list.length) continue;
    out.push({
      game_key: String(g?.key ?? ''),
      game_name: String(g?.game_name ?? ''),
      count: list.length,
      birthdays: list,
    });
  }
  return out;
}

// ——————————————————————————— 构建 ———————————————————————————

/**
 * feed.json（站点全量 feed）→ API 文件表。
 * 纯函数：同一 feed 必然产出同一份字节，便于 diff 与离线校验。
 */
export function buildApiBundle(feed: any, opts: BuildApiOptions = {}): ApiBundle {
  const genMs = parseMs(feed?.generated_at) ?? opts.now ?? Date.now();
  const meta: GeneratedMeta = {
    generated_at: toCstIso(genMs),
    generated_at_utc: new Date(genMs).toISOString(),
    cdn: {
      images: siteUrl(IMAGE_PUBLIC_DIR),
      api: siteUrl(API_PUBLIC_DIR),
    },
  };

  const games: any[] = (Array.isArray(feed?.data?.games) ? feed.data.games : []).map(projectGame);
  const news: ApiNewsItem[] = (Array.isArray(feed?.news) ? feed.news : []).map(toNewsItem).sort(byPublishedDesc);
  const media: any[] = (Array.isArray(feed?.media?.items) ? feed.media.items : []).map(projectMediaItem);
  const birthdays = groupBirthdays(games);
  const images = collectImages(games, news, media);

  // 分游戏索引：卡片上的「最新动态 / 官方影像」各自有独立端点，调用方不用拉全量再筛
  const newsByGame = new Map<string, ApiNewsItem[]>();
  for (const n of news) {
    if (!n.game_key) continue;
    const arr = newsByGame.get(n.game_key) ?? [];
    arr.push(n);
    newsByGame.set(n.game_key, arr);
  }
  const mediaByGame = new Map<string, any[]>();
  for (const m of media) {
    const gk = str(m?.game_key);
    if (!gk) continue;
    const arr = mediaByGame.get(gk) ?? [];
    arr.push(m);
    mediaByGame.set(gk, arr);
  }

  const dataFiles: ApiFile[] = [];
  const dataEndpoints: ApiEndpointMeta[] = [];
  const add = (p: string, body: unknown, description: string, count: number | null): void => {
    dataFiles.push({ path: p, body: JSON.stringify(body, null, 2) + '\n' });
    dataEndpoints.push(endpointMeta(p, description, count, meta.generated_at));
  };

  add('news.json', envelope(news, meta), '全量资讯（按 published_at 倒序，图片含站点地址 / 兼容回退 / 本地相对路径）', news.length);
  const latest = news.slice(0, LATEST_NEWS_LIMIT);
  add(`news/latest.json`, envelope(latest, meta), `最新 ${LATEST_NEWS_LIMIT} 条资讯（嵌入方通常只读这个）`, latest.length);
  add('games.json', envelope(games, meta), '全部游戏状态（含 up_banners 的 confidence/sources）', games.length);
  for (const game of games) {
    const key = str(game?.key);
    if (!key) continue;
    const name = String(game?.game_name ?? key);
    add(
      `games/${key}.json`,
      { ...envelopeHead(meta, 1), game },
      `单款游戏状态：${name}`,
      1,
    );
    const gNews = newsByGame.get(key) ?? [];
    add(
      `games/${key}/news.json`,
      envelope(gNews, meta),
      `${name} 的全部资讯（按 published_at 倒序）`,
      gNews.length,
    );
    const gMedia = mediaByGame.get(key) ?? [];
    add(
      `games/${key}/media.json`,
      envelope(gMedia, meta),
      `${name} 的官方影像（PV / 前瞻 / 短片）`,
      gMedia.length,
    );
  }
  add('media.json', envelope(media, meta), '版本 PV / 角色 PV 等影像条目', media.length);
  add('images.json', envelope(images, meta), '静态图片索引：游戏图标 / 前瞻图 / 影像封面 / 资讯图，含站点地址、兼容回退、本地路径与使用位置', images.length);
  add('birthdays.json', envelope(birthdays, meta), '角色生日（按游戏聚合，只含有生日的游戏）', birthdays.length);
  // feed.json 是「全量镜像」：刻意不加信封，保持与站点 docs/feed.json 完全同构，便于同构校验/替换
  add('feed.json', feed, '全量镜像：与站点 docs/feed.json 同构（需要 ui/data 全量字段时用它）', null);

  const index: ApiIndex = {
    api_version: API_VERSION,
    schema_version: API_SCHEMA_VERSION,
    generated_at: meta.generated_at,
    generated_at_utc: meta.generated_at_utc,
    counts: { games: games.length, news: news.length, media: media.length, images: images.length },
    endpoints: [
      endpointMeta('index.json', '端点总览（自描述：地址、条数、更新时刻）', null, meta.generated_at),
      ...dataEndpoints,
    ],
    cdn: meta.cdn,
    note: '静态只读 API：全部为纯 JSON 文件，无鉴权、无频控。本站托管于 Cloudflare Workers，API、图片与站点同源：cdn 字段为站点基址（默认根相对 /api/v1、/img，配置 SITE_BASE_URL 后为站点绝对地址）；endpoints[].raw_url 为兼容保留字段，与 url 相同。响应带 Access-Control-Allow-Origin: *，可直接跨站 fetch。时间字段为东八区 ISO（+08:00），generated_at_utc 为同一时刻的 UTC 表示。',
    rate_limit_note: '数据由 GitHub Actions 每天北京时间 09:30 刷新一次；Cloudflare 边缘按 _headers 规则缓存 /api/v1/* 与 /feed.json 5 分钟（Cache-Control: public, max-age=300）。建议客户端本地缓存 30 分钟以上，并以 generated_at 判断新旧。',
  };

  return {
    files: [
      { path: 'index.json', body: JSON.stringify(index, null, 2) + '\n' },
      ...dataFiles,
    ],
  };
}

/**
 * 把文件表写到 rootDir（通常是 docs/api/v1）。只写 api/v1 子树，不改 feed.json / 图片。
 * 返回实际写入的绝对路径，便于日志与测试断言。
 */
export function writeApiBundle(rootDir: string, bundle: ApiBundle): string[] {
  const root = path.resolve(rootDir);
  const written: string[] = [];
  for (const file of bundle.files) {
    const target = path.resolve(root, file.path);
    // bundle 内的路径由本模块拼装，仍然做一次越界校验：防止游戏 key 之类的外部数据带出 ".."
    if (target !== root && !target.startsWith(root + path.sep)) {
      throw new Error(`API 输出路径越界：${file.path}`);
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, file.body, 'utf8');
    written.push(target);
  }
  return written;
}
