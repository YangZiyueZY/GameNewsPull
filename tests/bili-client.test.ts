// 离线回归：B 站客户端对「Cookie 失效/未登录」的处理。
// 2026-12-15 起 GitHub Actions 连续 stale 的根因就是 BILIBILI_COOKIE 过期：
//   · nav 返回 code=-101（账号未登录），但 data.wbi_img 仍会给（WBI key 是公开的）；
//   · 旧实现按 code!==0 抛「获取 WBI key 失败: -101」，13 个官号全失败且看不出原因；
//   · 实际上动态接口对匿名请求返回 code=0 + 空列表，需要识别为登录态失效并给明确提示。
// 全部 fetch 用桩替换，不联网。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BiliClient } from '../apps/crawler/src/sources/bilibili/client.ts';

const WBI = { img_url: 'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png', sub_url: 'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01b4e2a3f4b1e.png' };
const NAV_LOGGED_OUT = { code: -101, message: '账号未登录', data: { isLogin: false, wbi_img: WBI } };
const NAV_LOGGED_IN = { code: 0, message: '0', data: { isLogin: true, uname: '测试号', wbi_img: WBI } };
const FEED_EMPTY = { code: 0, message: '0', data: { items: [], offset: '', has_more: false } };
const FEED_OK = { code: 0, message: '0', data: { items: [{ id_str: '1' }, { id_str: '2' }], offset: '2', has_more: true } };

function stubFetch(handler: (url: string) => any): { calls: string[]; restore: () => void } {
  const orig = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (input: any) => {
    const url = String(typeof input === 'string' ? input : input?.url ?? input);
    calls.push(url);
    const body = handler(url);
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = orig; } };
}

test('Cookie 失效（nav -101）时仍能取到公开 WBI key，checkLogin 返回 isLogin=false 而不是抛错', async () => {
  const stub = stubFetch(() => NAV_LOGGED_OUT);
  try {
    const client = new BiliClient();
    const state = await client.checkLogin(true);
    assert.deepEqual(state, { isLogin: false, uname: null });
    assert.equal(stub.calls.length, 1);
    assert.match(stub.calls[0], /\/x\/web-interface\/nav/);
  } finally { stub.restore(); }
});

test('Cookie 失效时 getDynamicFeed 立刻抛「Cookie 已失效/未登录」，不把匿名空列表当正常结果、不空转 3 个变体', async () => {
  const stub = stubFetch((url) => (url.includes('/feed/space') ? FEED_EMPTY : NAV_LOGGED_OUT));
  try {
    const client = new BiliClient();
    await assert.rejects(() => client.getDynamicFeed('401742377'), (e: any) => {
      assert.match(e.message, /Cookie 已失效或未登录/);
      assert.match(e.message, /BILIBILI_COOKIE/);
      return true;
    });
    // 1 次 nav（取 WBI key + 登录态）+ 1 次动态接口；不应有变体 2/3 的重试
    assert.equal(stub.calls.filter((u) => u.includes('/feed/space')).length, 1);
  } finally { stub.restore(); }
});

test('登录态正常时 getDynamicFeed 正常返回条目与分页 offset', async () => {
  const stub = stubFetch((url) => (url.includes('/feed/space') ? FEED_OK : NAV_LOGGED_IN));
  try {
    const client = new BiliClient();
    const state = await client.checkLogin(true);
    assert.deepEqual(state, { isLogin: true, uname: '测试号' });
    const feed = await client.getDynamicFeed('401742377');
    assert.equal(feed.items.length, 2);
    assert.equal(feed.offset, '2');
    assert.equal(feed.hasMore, true);
  } finally { stub.restore(); }
});

test('nav 连 wbi_img 都没有时才抛「获取 WBI key 失败」（接口变更/被拦截）', async () => {
  const stub = stubFetch(() => ({ code: -352, message: '风控校验失败', data: null }));
  try {
    const client = new BiliClient();
    await assert.rejects(() => client.checkLogin(true), /获取 WBI key 失败: -352/);
  } finally { stub.restore(); }
});
