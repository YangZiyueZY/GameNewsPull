// B 站 Cookie 体检：npm run doctor:bili
// 用途：更新 BILIBILI_COOKIE 后先跑它确认登录态与动态接口可用，再触发 GitHub Actions。
// 只发 2 个只读请求（nav / 动态首页），不改任何数据。
import 'dotenv/config';
import { BiliClient } from '../apps/crawler/src/sources/bilibili/client.ts';
import { GAMES } from '../apps/crawler/config/games.ts';

async function main(): Promise<void> {
  const cookie = process.env.BILIBILI_COOKIE || '';
  console.log('[doctor:bili] BILIBILI_COOKIE 是否设置:', !!cookie, '长度:', cookie.length);
  const client = new BiliClient();
  let ok = true;
  try {
    const state = await client.checkLogin(true);
    console.log('  登录态 isLogin =', state.isLogin, '| 账号 =', state.uname ?? '(未知)');
    if (!state.isLogin) {
      ok = false;
      console.error('  ✗ Cookie 已失效/未登录（nav code=-101）：请重新登录 bilibili.com，从请求头复制完整 Cookie');
      console.error('    （至少含 SESSDATA / bili_jct / DedeUserID / buvid3），同时更新 GitHub Secret BILIBILI_COOKIE 与本地 .env');
    }
  } catch (e: any) {
    ok = false;
    console.error('  ✗ 登录态检查失败:', e?.message ?? e);
  }
  if (ok) {
    const game = GAMES[0];
    try {
      const feed = await client.getDynamicFeed(game.mid);
      const first = feed.items[0];
      const title = first?.modules?.module_dynamic?.major?.archive?.title
        || first?.modules?.module_dynamic?.major?.opus?.title
        || String(first?.modules?.module_dynamic?.desc?.text || '').split('\n')[0]
        || '';
      console.log(`  动态接口抽样 ${game.name}(${game.mid}): items=${feed.items.length} hasMore=${feed.hasMore}`);
      if (!feed.items.length) { ok = false; console.error('  ✗ 动态接口返回空列表（Cookie 可能被风控或已失效）'); }
      else console.log('  ✓ 动态接口可用，示例标题:', title.slice(0, 40));
    } catch (e: any) {
      ok = false;
      console.error('  ✗ 动态接口调用失败:', e?.message ?? e);
    }
  }
  console.log(ok ? '[doctor:bili] 结论：Cookie 有效，可以触发 Actions 或本地 crawl' : '[doctor:bili] 结论：Cookie 不可用，请按上面提示更新后再试');
  process.exitCode = ok ? 0 : 1;
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
