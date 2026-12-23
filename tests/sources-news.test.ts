// 离线测试：官网外部资讯源（星布谷地 CMS / 白银之城官网）→ feed.news 合并与去重。
// fixture 是 2026-12-14 晚真实响应的裁剪快照（data/fixtures/sources/*-news-list.json）：
//   planet-cms-news-list.json          getContentList?iChanId=1262（按 dtCreateTime 取 12 月 10 条）
//   silverpalace-site-news-list.json   /server/index.php/home/news_list（announcements/news/events 混合 10 条）
// 只测纯函数与离线缓存路径，绝不联网；data/source-cache 是运行时缓存，不用于断言。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

import type { SourceContext } from '../apps/crawler/src/pools/types.ts';
import type { NewsItem } from '../apps/crawler/src/extract/normalize.ts';
import {
  cstTextToIso,
  parsePlanetNews,
  planetCmsImages,
} from '../apps/crawler/src/sources/news/planet-cms.ts';
import {
  parseSilverpalaceNews,
  spShowTimeIso,
} from '../apps/crawler/src/sources/news/silverpalace-site.ts';
import { mergeExternalNews, normalizeNewsTitle, dedupeNearDuplicateNews, summarySimilarity } from '../apps/crawler/src/sources/news/merge.ts';
import {
  collectExternalNews,
  NEWS_LOOKBACK_DAYS,
  NEWS_SOURCES,
} from '../apps/crawler/src/sources/news/registry.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE_DIR = resolve(ROOT, 'data/fixtures/sources');
/** 固定「当前时间」：2026-12-14 21:00（东八区） */
const NOW = Date.parse('2026-12-14T21:00:00+08:00');

function readFixture(name: string): any {
  return JSON.parse(fs.readFileSync(resolve(FIXTURE_DIR, name), 'utf8'));
}

function offlineCtx(overrides: Partial<SourceContext> = {}): SourceContext {
  return Object.assign({
    now: NOW,
    nowCst: '2026-12-14T21:00:00+08:00',
    cacheDir: FIXTURE_DIR,
    dataDir: resolve(ROOT, 'data'),
    offline: true,
    log: () => {},
  }, overrides) as SourceContext;
}

function newsItem(partial: Partial<NewsItem>): NewsItem {
  return Object.assign({
    id: 'x', game_key: 'petitplanet', game_name: '星布谷地', type: 'dynamic',
    title: '', summary: '', published_at: '2026-12-11T16:00:00+08:00', url: '',
    images: [], source_mid: '', source_name: '',
  }, partial) as NewsItem;
}

// ——————————————————————— 星布谷地 CMS ———————————————————————

test('cstTextToIso：东八区钟面 → ISO +08:00，非法日期不进位', () => {
  assert.equal(cstTextToIso('2026-12-11 16:34:20'), '2026-12-11T16:34:20+08:00');
  assert.equal(cstTextToIso('2026/12/1 9:05'), '2026-12-01T09:05:00+08:00');
  assert.equal(cstTextToIso('2026-02-30 10:00:00'), null, '2 月 30 日必须拒绝，不能进位到 3 月');
  assert.equal(cstTextToIso('2026-13-01 10:00:00'), null);
  assert.equal(cstTextToIso(''), null);
  assert.equal(cstTextToIso(null), null);
});

test('planetCmsImages：从 sExt 的 image[] 取 https 图，去重且坏 JSON 不抛错', () => {
  assert.deepEqual(planetCmsImages(JSON.stringify({ image: [{ url: 'https://a/1.jpg' }, { url: 'https://a/1.jpg' }, { url: 'http://a/2.jpg' }] })), ['https://a/1.jpg', 'http://a/2.jpg']);
  assert.deepEqual(planetCmsImages('{"image":[{"url":"javascript:alert(1)"}]}'), []);
  assert.deepEqual(planetCmsImages('not json'), []);
  assert.deepEqual(planetCmsImages(undefined), []);
});

test('parsePlanetNews：CMS 行 → NewsItem（标题/简介/创建时间/详情链接/封面）', () => {
  const rows = readFixture('planet-cms-news-list.json');
  const items = parsePlanetNews(rows);
  assert.equal(items.length, rows.length);
  const first = items.find((i) => i.title === '《星布谷地》同人周边运行指引（大陆地区）V1.0');
  assert.ok(first, '应解析出 12-11 16:34 的官网公告（这条 B 站官号没发，正是此前 feed_behind 的来源）');
  assert.equal(first!.game_key, 'petitplanet');
  assert.equal(first!.id, 'planet-cms:' + rows.find((r: any) => r.sTitle === first!.title).iInfoId);
  // 用 dtStartTime（12-11 18:00 上线）而不是 dtCreateTime（16:34 建稿）——才和 B 站官号发布时间对齐
  assert.equal(first!.published_at, '2026-12-11T18:00:00+08:00');
  assert.equal(first!.url, 'https://planet.mihoyo.com/news?tab=0&detail=' + rows.find((r: any) => r.sTitle === first!.title).iInfoId);
  assert.equal(first!.source_name, '星布谷地官网');
  assert.equal(first!.type, 'dynamic');
  assert.ok(Array.isArray(first!.images));
  assert.equal(first!.cover, first!.images[0]);
});

test('parsePlanetNews：start 缺失/晚于当前时间时回退 create；都缺则跳过', () => {
  const now = Date.parse('2026-12-14T21:00:00+08:00');
  const items = parsePlanetNews([
    { iInfoId: 1, sTitle: '定时发布', dtCreateTime: '2026-12-14 10:00:00', dtStartTime: '2026-12-20 09:00:00' },
    { iInfoId: 2, sTitle: '只有 create', dtCreateTime: '2026-12-14 10:00:00', dtStartTime: '' },
    { iInfoId: 3, sTitle: '只有 start', dtCreateTime: '', dtStartTime: '2026-12-13 10:00:00' },
  ], now);
  assert.deepEqual(items.map((i) => [i.title, i.published_at]), [
    ['定时发布', '2026-12-14T10:00:00+08:00'],
    ['只有 create', '2026-12-14T10:00:00+08:00'],
    ['只有 start', '2026-12-13T10:00:00+08:00'],
  ]);
});

test('parsePlanetNews：缺标题/缺时间/坏时间的行跳过，不猜', () => {
  const items = parsePlanetNews([
    { iInfoId: 1, sTitle: '', dtCreateTime: '2026-12-11 16:34:20' },
    { iInfoId: 2, sTitle: '没时间', dtCreateTime: '' },
    { iInfoId: 3, sTitle: '坏时间', dtCreateTime: '2026-02-30 10:00:00' },
    { iInfoId: '', sTitle: '没 id', dtCreateTime: '2026-12-11 16:34:20' },
    { iInfoId: 4, sTitle: '正常', sIntro: '正常', dtCreateTime: '2026-12-11 16:34:20' },
  ]);
  assert.deepEqual(items.map((i) => i.title), ['正常']);
  // sIntro 与标题相同时不重复堆两遍
  assert.equal(items[0].summary, '');
});

// ——————————————————————— 白银之城官网 ———————————————————————

test('spShowTimeIso：秒级时间戳 → 东八区 ISO，越界/非法返回 null', () => {
  assert.equal(spShowTimeIso(1797217200), '2026-12-14T11:00:00+08:00');
  assert.equal(spShowTimeIso('1796954400'), '2026-12-11T10:00:00+08:00');
  assert.equal(spShowTimeIso(0), null);
  assert.equal(spShowTimeIso('abc'), null);
  assert.equal(spShowTimeIso(9_999_999_999), null);
});

test('parseSilverpalaceNews：三分区列表 → NewsItem（详情链接/时间/封面），同 id 去重', () => {
  const rows = readFixture('silverpalace-site-news-list.json');
  const items = parseSilverpalaceNews(rows);
  assert.equal(items.length, rows.length);
  const pool = items.find((i) => i.title === '「蝼蚁的复仇」限时剧目开场');
  assert.ok(pool);
  assert.equal(pool!.game_key, 'silverpalace');
  assert.equal(pool!.url, 'https://www.silverpalace.cn/zh-cn/newsDetail?id=33');
  assert.equal(pool!.published_at, '2026-12-14T10:00:00+08:00');
  assert.equal(pool!.source_name, '白银之城官网');
  assert.ok(pool!.images.length >= 1);
  // 同 id 重复出现在多个分区时只留第一条
  const dup = parseSilverpalaceNews([rows[0], rows[0]]);
  assert.equal(dup.length, 1);
});

test('parseSilverpalaceNews：show_time 缺失回退 publish_date，坏日期跳过', () => {
  const items = parseSilverpalaceNews([
    { id: 1, title: '只有日期', desc: '', publish_date: '2026-12-11' },
    { id: 2, title: '都没', desc: '', publish_date: '' },
    { id: 3, title: '坏日期', desc: '', publish_date: '2026-12-40' },
  ]);
  assert.deepEqual(items.map((i) => [i.title, i.published_at]), [['只有日期', '2026-12-11T00:00:00+08:00']]);
});

// ——————————————————————— 合并与去重 ———————————————————————

test('normalizeNewsTitle：去话题标签/emoji/标点/空白', () => {
  assert.equal(normalizeNewsTitle('#白银之城##白银之城突袭上线# 「侦探实战手册」 一'), '侦探实战手册一');
  assert.equal(normalizeNewsTitle('🎉《白银之城》公测无人机天幕秀详情公开'), '白银之城公测无人机天幕秀详情公开');
  assert.equal(normalizeNewsTitle('「拾星入夜」活动说明'), '拾星入夜活动说明');
});

test('mergeExternalNews：同游戏同日同标题 → 保留 B 站那条，官网那条记为 dropped', () => {
  const base = [newsItem({ id: 'bili-1', game_key: 'silverpalace', game_name: '白银之城', title: '「拾星入夜」活动说明', published_at: '2026-12-12T13:00:00+08:00' })];
  const extra = [newsItem({ id: 'sp-site:36', game_key: 'silverpalace', title: '「拾星入夜」活动说明', published_at: '2026-12-12T13:00:00+08:00' })];
  const merged = mergeExternalNews(base, extra);
  assert.equal(merged.items.length, 1);
  assert.equal(merged.items[0].id, 'bili-1');
  assert.equal(merged.added.length, 0);
  assert.equal(merged.dropped.length, 1);
  assert.equal(merged.dropped[0].duplicate_of, 'bili-1');
  assert.equal(merged.dropped[0].reason, 'same-title');
});

test('mergeExternalNews：官号标题带游戏名、官网写短标题（「版本日历」 vs 「《白银之城》版本日历」）判重', () => {
  const base = [newsItem({ id: 'bili-2', game_key: 'silverpalace', title: '《白银之城》版本日历', published_at: '2026-12-12T12:00:00+08:00' })];
  const extra = [newsItem({ id: 'sp-site:26', game_key: 'silverpalace', title: '版本日历', published_at: '2026-12-12T11:30:00+08:00' })];
  const merged = mergeExternalNews(base, extra);
  assert.equal(merged.items.length, 1);
  assert.equal(merged.dropped[0].reason, 'same-title');
  // 归一化时剥掉游戏名，才不会把「官网短标题 vs 官号带游戏名的标题」当成两条
  assert.equal(normalizeNewsTitle('《白银之城》版本日历', ['白银之城', 'Silver Palace']), '版本日历');
});

test('mergeExternalNews：跨天但在 7 天窗口内的同标题（官网开服当天发 vs 官号提前两天预告）判重', () => {
  const base = [newsItem({ id: 'bili-3', game_key: 'silverpalace', game_name: '白银之城', title: '「她心、炉芯」限时独白开场', published_at: '2026-12-12T10:30:00+08:00' })];
  const extra = [newsItem({ id: 'sp-site:35', game_key: 'silverpalace', game_name: '白银之城', title: '「她心、炉芯」限时独白开场', published_at: '2026-12-14T10:00:00+08:00' })];
  const merged = mergeExternalNews(base, extra);
  assert.equal(merged.items.length, 1);
  assert.equal(merged.dropped[0].reason, 'same-title-nearby-day');
  assert.equal(merged.dropped[0].duplicate_of, 'bili-3');
  // 超出窗口（>7 天）的同标题不算重复
  const far = mergeExternalNews(
    [newsItem({ id: 'bili-4', game_key: 'silverpalace', game_name: '白银之城', title: '「她心、炉芯」限时独白开场', published_at: '2026-12-01T10:30:00+08:00' })],
    extra,
  );
  assert.equal(far.items.length, 2);
  assert.equal(far.dropped.length, 0);
});

test('mergeExternalNews：不同游戏同名不互杀；跨天只做精确标题匹配（短标题包含不跨天判重）', () => {
  const base = [
    newsItem({ id: 'bili-b', title: '活动说明', published_at: '2026-12-11T12:00:00+08:00' }),
    newsItem({ id: 'bili-cal', game_key: 'silverpalace', game_name: '白银之城', title: '《白银之城》版本日历', published_at: '2026-12-01T12:00:00+08:00' }),
  ];
  const extra = [
    // 同一天同名但不同游戏 → 保留
    newsItem({ id: 'sp-b', game_key: 'silverpalace', game_name: '白银之城', title: '活动说明', published_at: '2026-12-11T12:00:00+08:00' }),
    // 跨天 + 只满足「包含」不满足「精确同名」→ 不判重（避免把新版日历误杀）
    newsItem({ id: 'sp-cal', game_key: 'silverpalace', game_name: '白银之城', title: '版本日历', published_at: '2026-12-12T11:30:00+08:00' }),
    newsItem({ id: 'pl-c', game_key: 'petitplanet', title: '新公告', published_at: '2026-12-11T12:00:00+08:00' }),
  ];
  const merged = mergeExternalNews(base, extra);
  assert.equal(merged.items.length, 5);
  assert.equal(merged.dropped.length, 0);
});

test('mergeExternalNews：外部源之间互相去重（同一天同一公告只留一条）', () => {
  const extra = [
    newsItem({ id: 'sp:1', game_key: 'silverpalace', title: '「拾星入夜」活动说明', published_at: '2026-12-12T13:00:00+08:00' }),
    newsItem({ id: 'sp:2', game_key: 'silverpalace', title: '「拾星入夜」活动说明', published_at: '2026-12-12T13:00:01+08:00' }),
  ];
  const merged = mergeExternalNews([], extra);
  assert.deepEqual(merged.items.map((i) => i.id), ['sp:1']);
  assert.equal(merged.dropped.length, 1);
  assert.equal(merged.dropped[0].duplicate_of, 'sp:1');
});

// ——————————————————————— B 站自身的近重复 ———————————————————————

test('dedupeNearDuplicateNews：同标题 + 10 分钟内 + 摘要高度相似 → 只留先发那条', () => {
  const summary = '亲爱的侦探，欢迎回到白银城。《白银之城》已开启PC、iOS、安卓预下载，并将于2026年12月14日11:00正式开服。感谢全球玩家的关注和支持，公测后游戏内将追加开放「开幕签到」活动。';
  const base = [
    newsItem({ id: 'bili-a', game_key: 'silverpalace', game_name: '白银之城', title: '《白银之城》预下载开启！', published_at: '2026-12-11T10:30:05+08:00', summary: '亲爱的侦探，欢迎回到白银城。' + summary }),
    newsItem({ id: 'bili-b', game_key: 'silverpalace', game_name: '白银之城', title: '《白银之城》预下载开启！', published_at: '2026-12-11T10:31:53+08:00', summary: '#白银之城# #白银之城突袭上线# ' + summary }),
  ];
  const res = dedupeNearDuplicateNews(base);
  assert.deepEqual(res.items.map((i) => i.id), ['bili-a']);
  assert.equal(res.dropped.length, 1);
  assert.equal(res.dropped[0].duplicate_of, 'bili-a');
  assert.equal(res.dropped[0].reason, 'near-duplicate-10min');
  assert.ok(summarySimilarity(base[0].summary, base[1].summary) >= 0.6);
});

test('dedupeNearDuplicateNews：同标题但内容不同 / 相隔很久 → 都保留（不能误杀连载与不同公告）', () => {
  const base = [
    // 同一天两条不同角色的「档案启封」，同标题、内容不同、相隔 3 小时
    newsItem({ id: 'ba-1', game_key: 'bluearchive', game_name: '蔚蓝档案', title: '#蔚蓝档案# //////////档案启封//////////', published_at: '2026-12-12T11:00:00+08:00', summary: '■ 兰舞 咕咚咕咚头盔团的队长。' }),
    newsItem({ id: 'ba-2', game_key: 'bluearchive', game_name: '蔚蓝档案', title: '#蔚蓝档案# //////////档案启封//////////', published_at: '2026-12-12T14:00:00+08:00', summary: '■ 铃美（魔法） 作为崔尼蒂自警团的一员。' }),
    // 同标题但摘要完全不同，即使相隔 2 分钟也不合并
    newsItem({ id: 'yh-1', game_key: 'yh', game_name: '异环', title: '《异环》1.6版本前瞻特别节目回顾', published_at: '2026-12-09T20:05:00+08:00', summary: '《异环》1.6版本「绯愿的终幕曲」将于12月17日版本更新后开启！立刻下载>>>https://www.biligame.com/detail/?id=111795' }),
    newsItem({ id: 'yh-2', game_key: 'yh', game_name: '异环', title: '《异环》1.6版本前瞻特别节目回顾', published_at: '2026-12-09T20:06:00+08:00', summary: '1.6版本前瞻特别节目现已结束，感谢各位鉴定师的收看，我们为大家整理了本次节目的重要情报，点击下方图片即可查看！' }),
  ];
  const res = dedupeNearDuplicateNews(base);
  assert.equal(res.items.length, 4);
  assert.equal(res.dropped.length, 0);
});

test('mergeExternalNews：合并前先清掉 B 站自身近重复，再与官网去重', () => {
  const summary = '活动期间，侦探可使用「流光之钥」在「拾星入夜」中抽取获得马匹「夜驰」、角色外观「魔法一夜」等奖品。本活动为有限奖池，抽满10次即可获得池内全部奖品。';
  const base = [
    newsItem({ id: 'bili-x1', game_key: 'silverpalace', game_name: '白银之城', title: '「拾星入夜」活动说明', published_at: '2026-12-12T13:00:00+08:00', summary }),
    newsItem({ id: 'bili-x2', game_key: 'silverpalace', game_name: '白银之城', title: '「拾星入夜」活动说明', published_at: '2026-12-12T13:01:00+08:00', summary }),
  ];
  const extra = [newsItem({ id: 'sp-site:36', game_key: 'silverpalace', game_name: '白银之城', title: '「拾星入夜」活动说明', published_at: '2026-12-12T12:00:00+08:00', summary })];
  const merged = mergeExternalNews(base, extra);
  assert.deepEqual(merged.items.map((i) => i.id), ['bili-x1']);
  assert.equal(merged.dropped.filter((d) => d.reason === 'near-duplicate-10min').length, 1);
  assert.equal(merged.dropped.filter((d) => d.id === 'sp-site:36').length, 1);
});

// ——————————————————————— 采集（离线缓存） ———————————————————————

test('多游戏共享一个官网源也能各取所需：collectExternalNews 离线读缓存并过滤 45 天窗口', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'news-cache-'));
  const cache = (id: string, data: any) => fs.writeFileSync(path.join(dir, id + '.json'), JSON.stringify({ cached_at: '2026-12-14T21:00:00+08:00', data }, null, 1));
  cache('planet-cms-news', readFixture('planet-cms-news-list.json'));
  cache('silverpalace-site-news', readFixture('silverpalace-site-news-list.json'));
  try {
    const res = await collectExternalNews(offlineCtx({ cacheDir: dir }));
    assert.equal(res.items.filter((i) => i.game_key === 'petitplanet').length, 10);
    assert.equal(res.items.filter((i) => i.game_key === 'silverpalace').length, 10);
    assert.deepEqual(res.stats.map((s) => [s.id, s.ok, s.candidates]), [
      ['planet-cms-news', true, 10],
      ['silverpalace-site-news', true, 10],
    ]);
    // 窗口过滤：把「当前时间」推到 60 天后，45 天窗口内就没有这些条目了
    const later = await collectExternalNews(offlineCtx({ cacheDir: dir, now: NOW + (NEWS_LOOKBACK_DAYS + 15) * 86_400_000 }));
    assert.equal(later.items.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('collectExternalNews：缺缓存的源显式报 ok=false（不再伪装成 0 条成功），不影响其它源', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'news-cache-'));
  fs.writeFileSync(path.join(dir, 'planet-cms-news.json'), JSON.stringify({ cached_at: '2026-12-14T21:00:00+08:00', data: readFixture('planet-cms-news-list.json') }));
  try {
    const res = await collectExternalNews(offlineCtx({ cacheDir: dir }));
    const sp = res.stats.find((s) => s.id === 'silverpalace-site-news');
    // 2026-12-23 云端日志教训：抓取失败且无缓存时旧实现返回 []，health.news_sources 却显示 ok=true / 0 条，
    // 官网资讯被静默丢掉看不出来。现在必须 ok=false 并带 error。
    assert.equal(sp?.ok, false);
    assert.equal(sp?.candidates, 0, '缺缓存 → 0 条，不编造');
    assert.match(String(sp?.error || ''), /缓存/);
    assert.equal(res.items.filter((i) => i.game_key === 'petitplanet').length, 10);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('NEWS_SOURCES 登记了星布谷地与白银之城，覆盖的键都在 GAMES 里', async () => {
  const { GAMES } = await import('../apps/crawler/config/games.ts');
  const keys = new Set(GAMES.map((g) => g.key));
  assert.deepEqual(NEWS_SOURCES.map((s) => s.game_key).sort(), ['petitplanet', 'silverpalace']);
  assert.ok(NEWS_SOURCES.every((s) => keys.has(s.game_key)));
});
