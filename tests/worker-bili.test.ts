// 离线回归：Cloudflare Worker 的 B 站视频解析/流代理（apps/worker/src/index.ts）。
// 全部 fetch / 时间用桩注入（handleRequest 的 deps），不联网、不依赖真实 Cookie、可重复。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import {
  handleRequest,
  buildStreamPath,
} from '../apps/worker/src/index.ts';
import { BILI_REFERER, BILI_USER_AGENT, STREAM_TTL_SECONDS } from '../apps/worker/src/bili.ts';
import type { Env, FetchLike } from '../apps/worker/src/index.ts';

const COOKIE = 'SESSDATA=secret-sessdata-value; bili_jct=secret-jct-value; DedeUserID=123456; buvid3=secret-buvid-value';
const BVID = 'BV1xx411c7mD';
const NOW_MS = Date.UTC(2026, 11, 27, 0, 0, 0); // 固定时间 2026-12-27T00:00:00Z
const NOW_SEC = Math.floor(NOW_MS / 1000);
const SITE = 'https://gamenewspull.example.workers.dev';
const PRIMARY = 'https://upos-sz-mirrorcos.bilivideo.com/upgcxcode/11/22/33-1-192.mp4?deadline=1790000000&token=primary-token';
const BACKUP = 'https://upos-sz-mirrorali.edge.mountaintoys.cn:4483/upgcxcode/11/22/33-1-192.mp4?deadline=1790000000&token=backup-token';
const VIEW_OK = { code: 0, message: '0', data: { cid: 223344, aid: 112233, title: '测试视频标题', duration: 159 } };
const PLAY_OK = {
  code: 0,
  message: '0',
  data: { quality: 64, format: 'mp4720', durl: [{ url: PRIMARY, backup_url: [BACKUP] }] },
};
const COOKIE_FRAGMENTS = [
  'SESSDATA',
  'secret-sessdata-value',
  'secret-jct-value',
  'secret-buvid-value',
  'bili_jct=',
];
const VIEW_PREFIX = 'https://api.bilibili.com/x/web-interface/view';
const PLAYURL_PREFIX = 'https://api.bilibili.com/x/player/playurl';

interface RecordedCall {
  url: string;
  method: string;
  headers: Headers;
}

interface MockFetch {
  calls: RecordedCall[];
  fetch: FetchLike;
}

/** 注入用 fetch 桩：记录每次调用的 URL / 方法 / 请求头，返回由测试决定。 */
function mockFetch(handler: (call: RecordedCall) => Response | Promise<Response>): MockFetch {
  const calls: RecordedCall[] = [];
  const fetch: FetchLike = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    const call: RecordedCall = { url, method, headers };
    calls.push(call);
    return handler(call);
  };
  return { calls, fetch };
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });
const html = (status: number): Response =>
  new Response('<!doctype html><title>denied</title>', { status, headers: { 'content-type': 'text/html' } });
const depsOf = (fetchFn: FetchLike, nowMs = NOW_MS) => ({ fetch: fetchFn, now: () => nowMs });
const req = (path: string, init?: RequestInit): Request => new Request(SITE + path, init);
const playReq = (bvid = BVID): Request => req('/api/bili/play?bvid=' + encodeURIComponent(bvid));

function assertNoCookie(text: string, context: string): void {
  for (const fragment of COOKIE_FRAGMENTS) {
    assert.ok(!text.includes(fragment), context + ' 不应包含 Cookie 片段: ' + fragment);
  }
}

/** 用固定时间生成一个签名流链接（默认主地址 + 一个备用地址、10 分钟后过期）。 */
function streamPathFor(overrides: Partial<Parameters<typeof buildStreamPath>[0]> = {}): Promise<string> {
  return buildStreamPath({ url: PRIMARY, backups: [BACKUP], exp: NOW_SEC + 600, cookie: COOKIE, ...overrides });
}

/** 走一遍成功的 play 流程，返回响应、调用记录与 JSON body。 */
async function playSuccess(env: Env = { BILIBILI_COOKIE: COOKIE }) {
  const mock = mockFetch((call) => {
    if (call.url.startsWith(VIEW_PREFIX)) return json(VIEW_OK);
    if (call.url.startsWith(PLAYURL_PREFIX)) return json(PLAY_OK);
    throw new Error('unexpected fetch: ' + call.url);
  });
  const res = await handleRequest(playReq(), env, depsOf(mock.fetch));
  const body = await res.json();
  return { res, mock, body };
}

test('play 成功：带 Cookie 调 view + playurl，返回同源签名 stream（2 小时），响应不含 Cookie', async () => {
  const { res, mock, body } = await playSuccess();
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(body.ok, true);
  assert.equal(body.bvid, BVID);
  assert.equal(body.cid, 223344);
  assert.equal(body.aid, 112233);
  assert.equal(body.title, '测试视频标题');
  assert.equal(body.duration, 159);
  assert.equal(body.quality, 64);
  assert.equal(body.format, 'mp4720');
  const exp = NOW_SEC + STREAM_TTL_SECONDS;
  assert.equal(exp, NOW_SEC + 7200);
  assert.equal(body.expires_at, new Date(exp * 1000).toISOString());
  assert.match(body.stream, /^\/api\/bili\/stream\?/);
  const streamUrl = new URL(body.stream, SITE);
  assert.equal(streamUrl.pathname, '/api/bili/stream');
  assert.equal(Number(streamUrl.searchParams.get('exp')), exp);
  assert.match(streamUrl.searchParams.get('sig') ?? '', /^[0-9a-f]{64}$/);
  assert.equal(Buffer.from(streamUrl.searchParams.get('u') ?? '', 'base64url').toString('utf8'), PRIMARY);
  const backups = (streamUrl.searchParams.get('bk') ?? '')
    .split(',')
    .filter(Boolean)
    .map((token) => Buffer.from(token, 'base64url').toString('utf8'));
  assert.deepEqual(backups, [BACKUP]);

  // 调用了 B 站两个接口，且都带 Cookie / 浏览器 UA / Referer
  assert.deepEqual(mock.calls.map((c) => new URL(c.url).pathname), ['/x/web-interface/view', '/x/player/playurl']);
  for (const call of mock.calls) {
    assert.equal(call.headers.get('cookie'), COOKIE);
    assert.equal(call.headers.get('referer'), BILI_REFERER);
    assert.equal(call.headers.get('user-agent'), BILI_USER_AGENT);
  }
  const viewUrl = new URL(mock.calls[0].url);
  assert.equal(viewUrl.searchParams.get('bvid'), BVID);
  const playUrl = new URL(mock.calls[1].url);
  assert.equal(playUrl.searchParams.get('bvid'), BVID);
  assert.equal(playUrl.searchParams.get('cid'), '223344');
  assert.equal(playUrl.searchParams.get('qn'), '64');
  assert.equal(playUrl.searchParams.get('fnval'), '1');
  assert.equal(playUrl.searchParams.get('fnver'), '0');
  assert.equal(playUrl.searchParams.get('fourk'), '1');
  assertNoCookie(JSON.stringify(body), 'play 响应');
});

test('play 回退：带 Cookie 的 playurl 返回 -101 时，去掉 Cookie 重试并成功', async () => {
  const mock = mockFetch((call) => {
    if (call.url.startsWith(VIEW_PREFIX)) return json(VIEW_OK);
    if (call.url.startsWith(PLAYURL_PREFIX)) {
      return call.headers.get('cookie')
        ? json({ code: -101, message: '账号未登录', data: null })
        : json(PLAY_OK);
    }
    throw new Error('unexpected fetch: ' + call.url);
  });
  const res = await handleRequest(playReq(), { BILIBILI_COOKIE: COOKIE }, depsOf(mock.fetch));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.quality, 64);
  const playCalls = mock.calls.filter((c) => c.url.startsWith(PLAYURL_PREFIX));
  assert.equal(playCalls.length, 2);
  assert.equal(playCalls[0].headers.get('cookie'), COOKIE);
  assert.equal(playCalls[1].headers.get('cookie'), null);
  for (const call of playCalls) {
    assert.equal(call.headers.get('referer'), BILI_REFERER);
    assert.match(call.headers.get('user-agent') ?? '', /Chrome\//);
  }
  assertNoCookie(JSON.stringify(body), '回退后的 play 响应');
});

test('play 回退：带 Cookie 的 playurl 返回 code 0 但 durl 为空时，去掉 Cookie 重试并成功', async () => {
  const mock = mockFetch((call) => {
    if (call.url.startsWith(VIEW_PREFIX)) return json(VIEW_OK);
    if (call.url.startsWith(PLAYURL_PREFIX)) {
      return call.headers.get('cookie')
        ? json({ code: 0, message: '0', data: { quality: 64, format: 'mp4720', durl: [] } })
        : json(PLAY_OK);
    }
    throw new Error('unexpected fetch: ' + call.url);
  });
  const res = await handleRequest(playReq(), { BILIBILI_COOKIE: COOKIE }, depsOf(mock.fetch));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  const playCalls = mock.calls.filter((c) => c.url.startsWith(PLAYURL_PREFIX));
  assert.equal(playCalls.length, 2);
  assert.equal(playCalls[0].headers.get('cookie'), COOKIE);
  assert.equal(playCalls[1].headers.get('cookie'), null);
});

test('play 无 Cookie 环境变量：匿名调用一次并返回低清 stream，签名密钥用 anon 派生', async () => {
  const mock = mockFetch((call) => {
    if (call.url.startsWith(VIEW_PREFIX)) return json(VIEW_OK);
    if (call.url.startsWith(PLAYURL_PREFIX)) {
      return json({ code: 0, message: '0', data: { quality: 32, format: 'mp4', durl: [{ url: PRIMARY, backup_url: [] }] } });
    }
    throw new Error('unexpected fetch: ' + call.url);
  });
  const res = await handleRequest(playReq(), {}, depsOf(mock.fetch));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.quality, 32);
  assert.equal(mock.calls.length, 2);
  for (const call of mock.calls) assert.equal(call.headers.get('cookie'), null);

  // 同一个（无 Cookie）Worker 上，该链接可以通过 stream 验签
  const upstream = mockFetch(() => new Response(new Uint8Array([0]), { status: 200, headers: { 'content-type': 'video/mp4' } }));
  const streamRes = await handleRequest(req(body.stream), {}, depsOf(upstream.fetch));
  assert.equal(streamRes.status, 200);
  assert.equal(upstream.calls.length, 1);
  assert.equal(upstream.calls[0].url, PRIMARY);
});

test('play 参数校验：bvid 非法/缺失 400，非 GET 405，且都不请求 B 站', async () => {
  const mock = mockFetch(() => {
    throw new Error('不应发生上游请求');
  });
  const invalidPaths = [
    '/api/bili/play',
    '/api/bili/play?bvid=',
    '/api/bili/play?bvid=BV123',
    '/api/bili/play?bvid=bv1xx411c7mD',
    '/api/bili/play?bvid=BV1xx411c7mDx',
    '/api/bili/play?bvid=AV1xx411c7mD',
  ];
  for (const path of invalidPaths) {
    const res = await handleRequest(req(path), { BILIBILI_COOKIE: COOKIE }, depsOf(mock.fetch));
    assert.equal(res.status, 400, path);
    const body = await res.json();
    assert.equal(body.ok, false);
    assert.equal(body.error.code, 'invalid_bvid');
    assert.ok(typeof body.error.message === 'string' && body.error.message.length > 0);
    assertNoCookie(JSON.stringify(body), path);
  }
  const post = await handleRequest(req('/api/bili/play?bvid=' + BVID, { method: 'POST' }), { BILIBILI_COOKIE: COOKIE }, depsOf(mock.fetch));
  assert.equal(post.status, 405);
  assert.equal(post.headers.get('allow'), 'GET');
  assert.equal(mock.calls.length, 0);
});

test('stream 成功：验签后带 Referer/UA/Range 请求上游，透传 206 与 Range 响应头，附加 CORS/缓存', async () => {
  const path = await streamPathFor();
  const mock = mockFetch((call) => {
    assert.equal(call.url, PRIMARY);
    return new Response(new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7]), {
      status: 206,
      headers: {
        'content-type': 'video/mp4',
        'content-length': '8',
        'content-range': 'bytes 0-7/30000000',
        'accept-ranges': 'bytes',
        'x-upstream-only': 'should-not-pass',
      },
    });
  });
  const res = await handleRequest(req(path, { headers: { Range: 'bytes=0-7' } }), { BILIBILI_COOKIE: COOKIE }, depsOf(mock.fetch));
  assert.equal(res.status, 206);
  assert.equal(res.headers.get('content-type'), 'video/mp4');
  assert.equal(res.headers.get('content-length'), '8');
  assert.equal(res.headers.get('content-range'), 'bytes 0-7/30000000');
  assert.equal(res.headers.get('accept-ranges'), 'bytes');
  assert.equal(res.headers.get('cache-control'), 'public, max-age=3600');
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
  assert.equal(res.headers.get('x-upstream-only'), null, '不应透传无关的上游响应头');
  assert.deepEqual([...new Uint8Array(await res.arrayBuffer())], [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.equal(mock.calls.length, 1);
  const call = mock.calls[0];
  assert.equal(call.method, 'GET');
  assert.equal(call.headers.get('range'), 'bytes=0-7');
  assert.equal(call.headers.get('referer'), BILI_REFERER);
  assert.equal(call.headers.get('user-agent'), BILI_USER_AGENT);
  assert.equal(call.headers.get('cookie'), null, '取流请求不得携带账号 Cookie');
});

test('stream HEAD：转发 HEAD 并透传 content-length，不返回响应体', async () => {
  const path = await streamPathFor({ backups: [] });
  const mock = mockFetch(() =>
    new Response(null, {
      status: 200,
      headers: { 'content-type': 'video/mp4', 'content-length': '30000000', 'accept-ranges': 'bytes' },
    }),
  );
  const res = await handleRequest(req(path, { method: 'HEAD' }), { BILIBILI_COOKIE: COOKIE }, depsOf(mock.fetch));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-length'), '30000000');
  assert.equal(res.headers.get('accept-ranges'), 'bytes');
  assert.equal(res.headers.get('cache-control'), 'public, max-age=3600');
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
  assert.equal(await res.text(), '');
  assert.equal(mock.calls.length, 1);
  assert.equal(mock.calls[0].method, 'HEAD');
  assert.equal(mock.calls[0].headers.get('cookie'), null);
});

test('stream 校验：篡改签名/篡改地址/换 Cookie/过期/缺参/非 https 均 403，且不请求上游', async () => {
  const mock = mockFetch(() => {
    throw new Error('不应发生上游请求');
  });
  const base = new URL(await streamPathFor(), SITE);

  const badSig = new URL(base);
  const sig = badSig.searchParams.get('sig') ?? '';
  badSig.searchParams.set('sig', (sig[0] === '0' ? '1' : '0') + sig.slice(1));

  const badU = new URL(base);
  badU.searchParams.set('u', Buffer.from('https://evil.example/x.mp4').toString('base64url'));

  const badFormat = new URL(base);
  badFormat.searchParams.set('sig', 'zzzz');

  const missingSig = new URL(base);
  missingSig.searchParams.delete('sig');

  const expired = new URL(await streamPathFor({ exp: NOW_SEC - 1 }), SITE);
  const httpLink = new URL(await streamPathFor({ url: 'http://upos-sz-mirrorcos.bilivideo.com/x.mp4', backups: [] }), SITE);

  const cases: Array<{ name: string; url: string; cookie?: string; nowMs?: number; code: string }> = [
    { name: '篡改 sig', url: badSig.toString(), code: 'bad_signature' },
    { name: '篡改 u', url: badU.toString(), code: 'bad_signature' },
    { name: '换 Cookie（密钥变化）', url: base.toString(), cookie: 'SESSDATA=another-account-cookie', code: 'bad_signature' },
    { name: '过期', url: expired.toString(), nowMs: NOW_MS, code: 'link_expired' },
    { name: '缺 sig', url: missingSig.toString(), code: 'bad_link' },
    { name: '非法 sig 格式', url: badFormat.toString(), code: 'bad_link' },
    { name: '非 https 上游', url: httpLink.toString(), code: 'bad_upstream' },
  ];
  for (const c of cases) {
    const env: Env = { BILIBILI_COOKIE: c.cookie === undefined ? COOKIE : c.cookie };
    const res = await handleRequest(new Request(c.url), env, depsOf(mock.fetch, c.nowMs ?? NOW_MS));
    assert.equal(res.status, 403, c.name);
    assert.equal(res.headers.get('access-control-allow-origin'), '*', c.name);
    assert.equal(res.headers.get('cache-control'), 'no-store', c.name);
    const body = await res.json();
    assert.equal(body.ok, false, c.name);
    assert.equal(body.error.code, c.code, c.name);
    assertNoCookie(JSON.stringify(body), c.name);
  }
  assert.equal(mock.calls.length, 0, '校验失败不应请求上游');
});

test('stream 回退：主地址 403 或网络异常时依次尝试 backup_url，最终成功', async () => {
  // ① 主地址返回 403 错误页 → 备用地址 206
  const path1 = await streamPathFor();
  const mock1 = mockFetch((call) => {
    if (call.url === PRIMARY) return html(403);
    if (call.url === BACKUP) {
      return new Response(new Uint8Array([9, 8, 7]), {
        status: 206,
        headers: { 'content-type': 'video/mp4', 'content-range': 'bytes 0-2/3', 'accept-ranges': 'bytes' },
      });
    }
    throw new Error('unexpected fetch: ' + call.url);
  });
  const res1 = await handleRequest(req(path1, { headers: { Range: 'bytes=0-2' } }), { BILIBILI_COOKIE: COOKIE }, depsOf(mock1.fetch));
  assert.equal(res1.status, 206);
  assert.equal(res1.headers.get('content-range'), 'bytes 0-2/3');
  assert.deepEqual([...new Uint8Array(await res1.arrayBuffer())], [9, 8, 7]);
  assert.deepEqual(mock1.calls.map((c) => c.url), [PRIMARY, BACKUP]);
  for (const call of mock1.calls) {
    assert.equal(call.headers.get('referer'), BILI_REFERER);
    assert.match(call.headers.get('user-agent') ?? '', /Chrome\//);
    assert.equal(call.headers.get('range'), 'bytes=0-2');
    assert.equal(call.headers.get('cookie'), null);
  }

  // ② 主地址网络异常 → 备用地址 200
  const path2 = await streamPathFor();
  const mock2 = mockFetch((call) => {
    if (call.url === PRIMARY) throw new Error('connect failed');
    return new Response(new Uint8Array([1]), { status: 200, headers: { 'content-type': 'video/mp4' } });
  });
  const res2 = await handleRequest(req(path2), { BILIBILI_COOKIE: COOKIE }, depsOf(mock2.fetch));
  assert.equal(res2.status, 200);
  assert.equal(res2.headers.get('cache-control'), 'public, max-age=3600');
  assert.deepEqual(mock2.calls.map((c) => c.url), [PRIMARY, BACKUP]);
});

test('stream 上游全部失败：返回 502 JSON（不透传上游错误页），带 CORS 与 no-store', async () => {
  const path = await streamPathFor();
  const mock = mockFetch((call) => (call.url === PRIMARY ? html(403) : html(502)));
  const res = await handleRequest(req(path), { BILIBILI_COOKIE: COOKIE }, depsOf(mock.fetch));
  assert.equal(res.status, 502);
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const text = await res.text();
  assert.ok(!text.includes('denied'), '不应把上游错误页透传给浏览器');
  const body = JSON.parse(text);
  assert.equal(body.ok, false);
  assert.equal(body.error.code, 'upstream_failed');
  assert.equal(mock.calls.length, 2);
  assertNoCookie(text, 'upstream 失败响应');
});

test('stream OPTIONS：204 + CORS 预检头，不请求上游', async () => {
  const mock = mockFetch(() => {
    throw new Error('不应发生上游请求');
  });
  const res = await handleRequest(req('/api/bili/stream', { method: 'OPTIONS' }), {}, depsOf(mock.fetch));
  assert.equal(res.status, 204);
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
  assert.equal(res.headers.get('access-control-allow-methods'), 'GET, HEAD, OPTIONS');
  assert.match(res.headers.get('access-control-allow-headers') ?? '', /Range/);
  assert.match(res.headers.get('access-control-expose-headers') ?? '', /Content-Range/);
  assert.equal(mock.calls.length, 0);
});

test('错误路径绝不回显 Cookie：view / playurl 失败或 fetch 抛错都只返回通用错误', async () => {
  // view：带 Cookie 返回 HTTP 500，无 Cookie 返回 -101
  const mock1 = mockFetch((call) => {
    if (call.url.startsWith(VIEW_PREFIX)) {
      return call.headers.get('cookie') ? html(500) : json({ code: -101, message: '账号未登录', data: null });
    }
    throw new Error('unexpected fetch: ' + call.url);
  });
  const res1 = await handleRequest(playReq(), { BILIBILI_COOKIE: COOKIE }, depsOf(mock1.fetch));
  assert.equal(res1.status, 502);
  const text1 = await res1.text();
  assertNoCookie(text1, 'view 失败响应');
  assert.equal(JSON.parse(text1).error.code, 'bili_cookie_invalid');

  // playurl：带 Cookie 返回 -101，无 Cookie 返回 -352
  const mock2 = mockFetch((call) => {
    if (call.url.startsWith(VIEW_PREFIX)) return json(VIEW_OK);
    if (call.url.startsWith(PLAYURL_PREFIX)) {
      return json({ code: call.headers.get('cookie') ? -101 : -352, message: '账号未登录', data: null });
    }
    throw new Error('unexpected fetch: ' + call.url);
  });
  const res2 = await handleRequest(playReq(), { BILIBILI_COOKIE: COOKIE }, depsOf(mock2.fetch));
  assert.equal(res2.status, 502);
  const text2 = await res2.text();
  assertNoCookie(text2, 'playurl 失败响应');
  assert.equal(JSON.parse(text2).error.code, 'bili_cookie_invalid');

  // fetch 抛出的异常消息里带 Cookie 时，响应也不能带出来
  const mock3 = mockFetch((call) => {
    if (call.url.startsWith(VIEW_PREFIX)) return json(VIEW_OK);
    throw new Error('boom ' + COOKIE);
  });
  const res3 = await handleRequest(playReq(), { BILIBILI_COOKIE: COOKIE }, depsOf(mock3.fetch));
  assert.equal(res3.status, 502);
  const text3 = await res3.text();
  assertNoCookie(text3, '网络异常响应');
  assert.equal(JSON.parse(text3).error.code, 'bili_upstream_failed');
});

test('兜底路由：非 /api/bili 路径交给 env.ASSETS；无 ASSETS 时 404；未知 /api/bili 路径 404 JSON', async () => {
  let assetCalls = 0;
  const assets: NonNullable<Env['ASSETS']> = {
    async fetch(input) {
      assetCalls += 1;
      const target = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      return new Response('asset:' + new URL(target).pathname, { status: 200 });
    },
  };
  const noUpstream = depsOf(() => {
    throw new Error('不应发生上游请求');
  });
  const res = await handleRequest(req('/api/v1/news/latest.json'), { ASSETS: assets }, noUpstream);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'asset:/api/v1/news/latest.json');
  assert.equal(assetCalls, 1);

  const missing = await handleRequest(req('/index.html'), {}, noUpstream);
  assert.equal(missing.status, 404);

  const unknown = await handleRequest(req('/api/bili/unknown'), { ASSETS: assets }, noUpstream);
  assert.equal(unknown.status, 404);
  assert.equal((await unknown.json()).error.code, 'not_found');
  assert.equal(assetCalls, 1, '未知 /api/bili 路径不应转发给静态资源');
});

// —— B 站 API 中转（BILI_RELAY_URL + BILI_RELAY_SECRET）：出口直连 B 站 API 受风控时使用 ——
const RELAY_URL = 'https://bili-relay.example.dev';
const RELAY_SECRET = 'relay-secret-for-test';

test('配置 relay：经 /api/relay 调 view + playurl（HMAC 签名头、Cookie 透传），响应不含 Cookie', async () => {
  const mock = mockFetch((call) => {
    if (call.url === RELAY_URL + '/api/relay') {
      const target = call.headers.get('x-bili-target') || '';
      const ts = call.headers.get('x-bili-ts') || '';
      const sig = call.headers.get('x-bili-sig') || '';
      assert.match(ts, /^\d{13}$/);
      const expected = createHmac('sha256', RELAY_SECRET).update(ts + '\n' + target).digest('hex');
      assert.equal(sig, expected, 'x-bili-sig 必须是 HMAC-SHA256(secret, ts + \\n + target)');
      assert.equal(call.headers.get('x-bili-cookie'), COOKIE);
      assert.equal(call.headers.get('x-bili-referer'), BILI_REFERER);
      assert.equal(call.headers.get('x-bili-ua'), BILI_USER_AGENT);
      if (target.startsWith(VIEW_PREFIX)) return json(VIEW_OK);
      if (target.startsWith(PLAYURL_PREFIX)) return json(PLAY_OK);
    }
    throw new Error('unexpected fetch: ' + call.url);
  });
  const env: Env = { BILIBILI_COOKIE: COOKIE, BILI_RELAY_URL: RELAY_URL, BILI_RELAY_SECRET: RELAY_SECRET };
  const res = await handleRequest(playReq(), env, depsOf(mock.fetch));
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.ok, true);
  assert.equal(mock.calls.length, 2, 'view + playurl 都经 relay');
  assert.ok(mock.calls.every((c) => c.url === RELAY_URL + '/api/relay'));
  assertNoCookie(JSON.stringify(body), 'relay play 响应');
});

test('relay 失败（401）时回退直连 B 站接口', async () => {
  const mock = mockFetch((call) => {
    if (call.url === RELAY_URL + '/api/relay') return json({ error: 'bad signature' }, 401);
    if (call.url.startsWith(VIEW_PREFIX)) return json(VIEW_OK);
    if (call.url.startsWith(PLAYURL_PREFIX)) return json(PLAY_OK);
    throw new Error('unexpected fetch: ' + call.url);
  });
  const env: Env = { BILIBILI_COOKIE: COOKIE, BILI_RELAY_URL: RELAY_URL, BILI_RELAY_SECRET: RELAY_SECRET };
  const res = await handleRequest(playReq(), env, depsOf(mock.fetch));
  assert.equal(res.status, 200);
  assert.equal(mock.calls.length, 4, 'relay(view)→direct(view)→relay(playurl)→direct(playurl)');
  assert.equal(mock.calls[1].url, VIEW_PREFIX + '?bvid=' + BVID);
  assert.ok(mock.calls[3].url.startsWith(PLAYURL_PREFIX));
});
