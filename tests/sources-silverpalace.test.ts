// 离线测试：白银之城官网公告（silverpalace-site，L0）——限时剧目/独白卡池 + 官方概率公示。
// fixture 全部是 2026-12-14 公测首日真实响应的原样快照（data/fixtures/sources/silverpalace-site-*.json）：
//   列表 https://www.silverpalace.cn/server/index.php/home/news_list?lang=zh-cn&type=events&page=1&size=10
//   正文 https://www.silverpalace.cn/server/index.php/home/news_detail?id=33|35
// 测试用 offline ctx，绝不联网；data/source-cache 是运行时缓存，禁止用于断言。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

import type { SourceContext } from '../apps/crawler/src/pools/types.ts';
import {
  SP_API_BASE,
  collectSilverpalaceSite,
  parseSpDateTime,
  parseSpNewsList,
  parseSpNewsListPayload,
  parseSpOpenRange,
  parseSpPoolArticle,
  parseSpPoolFacts,
  parseSpPoolTitle,
  silverpalaceSiteAdapter,
  spDetailUrl,
  spListUrl,
} from '../apps/crawler/src/sources/silverpalace/site.ts';
import type { SpListItem } from '../apps/crawler/src/sources/silverpalace/site.ts';
import { resolvePools } from '../apps/crawler/src/pools/resolver.ts';
import { visiblePools } from '../apps/crawler/src/pools/resolver.ts';
import { SOURCE_ADAPTERS } from '../apps/crawler/src/sources/registry.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE_DIR = resolve(ROOT, 'data/fixtures/sources');
/** 固定「当前时间」：2026-12-14T13:10:00+08:00（公测首日 11:00 开服之后） */
const NOW = Date.parse('2026-12-14T13:10:00+08:00');
const FETCHED_AT = '2026-12-14T13:10:00+08:00';

function offlineCtx(overrides: Partial<SourceContext> = {}): SourceContext {
  const logs: string[] = [];
  return Object.assign({
    now: NOW,
    nowCst: FETCHED_AT,
    cacheDir: FIXTURE_DIR,
    dataDir: resolve(ROOT, 'data'),
    offline: true,
    log: (...args: unknown[]) => { logs.push(args.map((a) => String(a)).join(' ')); },
  }, overrides) as SourceContext;
}

function fixture(cacheId: string): any {
  const payload = JSON.parse(fs.readFileSync(resolve(FIXTURE_DIR, cacheId + '.json'), 'utf8'));
  return payload.data;
}

const listCache: { url: string; pages: any[] } = fixture('silverpalace-site-list');
const items = parseSpNewsList(listCache.pages);
const article = (id: string): any => fixture('silverpalace-site-article-' + id);
const itemOf = (id: string): SpListItem => {
  const hit = items.find((it) => it.id === id);
  assert.ok(hit, '列表快照里找不到公告 ' + id);
  return hit!;
};

// ————————————————— 元信息 / 入口 —————————————————

test('silverpalace-site：适配器元信息与注册表挂载', () => {
  assert.equal(silverpalaceSiteAdapter.id, 'silverpalace-site');
  assert.equal(silverpalaceSiteAdapter.tier, 'L0');
  assert.deepEqual(silverpalaceSiteAdapter.games, ['silverpalace']);
  assert.match(silverpalaceSiteAdapter.label, /白银之城/);
  assert.equal(typeof silverpalaceSiteAdapter.collect, 'function');
  assert.ok(SOURCE_ADAPTERS.includes(silverpalaceSiteAdapter), '必须在 sources/registry.ts 注册');
});

test('silverpalace-site：接口 base 来自 apiBase=/server/index.php（不是裸 /home/news_list）', () => {
  assert.equal(SP_API_BASE, 'https://www.silverpalace.cn/server/index.php');
  assert.equal(
    spListUrl(1),
    'https://www.silverpalace.cn/server/index.php/home/news_list?lang=zh-cn&type=events&page=1&size=10',
  );
  assert.equal(
    spDetailUrl('33'),
    'https://www.silverpalace.cn/server/index.php/home/news_detail?id=33&lang=zh-cn',
  );
});

// ————————————————— 列表 —————————————————

test('silverpalace-site：活动列表快照（8 条，卡池公告 2 条在最前）', () => {
  assert.equal(items.length, 8);
  assert.deepEqual(items.map((it) => it.id), ['35', '33', '36', '26', '32', '34', '24', '5']);
  assert.equal(items[0].title, '「她心、炉芯」限时独白开场');
  assert.equal(items[1].title, '「蝼蚁的复仇」限时剧目开场');
  assert.equal(items[0].category, 'events');
  assert.equal(items[0].publish_date, '2026-12-14');
  assert.equal(items[0].show_time, 1797213600);
  // 非卡池公告（活动说明/礼包/行令…）不应被当成卡池
  assert.equal(parseSpPoolTitle(items[2].title), null);
  assert.equal(parseSpPoolTitle(items[3].title), null);
});

test('silverpalace-site：列表解析容错（缺 id/标题丢弃、多页按 id 去重）', () => {
  const page = { data: { list: [
    { id: '2', title: 'b', show_time: 100 },
    { id: '1', title: 'a', show_time: 200 },
    { id: '2', title: 'b-dup', show_time: 100 },
    { id: '3', title: '' },
    { title: 'no-id' },
  ] } };
  const parsed = parseSpNewsListPayload(page);
  assert.deepEqual(parsed.map((it) => it.id), ['2', '1']);
  const merged = parseSpNewsList([page, page]);
  assert.deepEqual(merged.map((it) => it.id), ['1', '2']);
  assert.deepEqual(parseSpNewsList([]), []);
  assert.deepEqual(parseSpNewsListPayload({ code: -403, desc: 'forbidden' }), []);
});

// ————————————————— 时间 —————————————————

test('silverpalace-site：日期解析（年月日 / 斜杠 / 短横线，异常日返回 null）', () => {
  assert.equal(parseSpDateTime('2027年1月4日 11:59:59'), '2027-01-04T11:59:59+08:00');
  assert.equal(parseSpDateTime('2027/2/17 3:59:59'), '2027-02-17T03:59:59+08:00');
  assert.equal(parseSpDateTime('2027-01-04 11:59'), '2027-01-04T11:59:00+08:00');
  assert.equal(parseSpDateTime('2027年2月30日 11:59:59'), null);
  assert.equal(parseSpDateTime('服务器开放后'), null);
});

test('silverpalace-site：开放时间区间（起点「服务器开放后」→ null，不拿公测时间回填）', () => {
  const apiText = '◇【开放时间】\n\n◆ 服务器开放后 ~ 2027年1月4日 11:59:59（服务器时间）\n';
  const range = parseSpOpenRange(apiText);
  assert.equal(range.start_at, null);
  assert.equal(range.end_at, '2027-01-04T11:59:59+08:00');
  assert.equal(range.raw, '服务器开放后 ~ 2027年1月4日 11:59:59');

  // 起止都有绝对时刻时才给 start_at（未来复刻公告的常见写法）
  const both = parseSpOpenRange('◇【开放时间】\n◆ 2027年1月5日 11:00:00 ~ 2027年2月1日 04:59:59（UTC+8）');
  assert.equal(both.start_at, '2027-01-05T11:00:00+08:00');
  assert.equal(both.end_at, '2027-02-01T04:59:59+08:00');

  assert.deepEqual(parseSpOpenRange('正文里没有时间'), { start_at: null, end_at: null, raw: null });
});

// ————————————————— 概率公示 —————————————————

test('silverpalace-site：角色池概率公示（基础 0.4% / 综合 1.4% / 100 次保底）', () => {
  const facts = parseSpPoolFacts(article('33').data.content);
  assert.equal(facts.base_rate, 0.4);
  assert.equal(facts.combo_rate, 1.4);
  assert.equal(facts.pity_pulls, 100);
  assert.equal(facts.currency, '审视弹');
  assert.equal(facts.five_star, '灰姑娘');
  assert.deepEqual(facts.four_star, ['边沁', '尔阁', '法索']);
  assert.equal(facts.share_pity, true);
  assert.equal(facts.open_text, '服务器开放后 ~ 2027年1月4日 11:59:59');
});

test('silverpalace-site：动机池概率公示（基础 0.4% / 综合 1.5% / 80 次保底）', () => {
  const facts = parseSpPoolFacts(article('35').data.content);
  assert.equal(facts.base_rate, 0.4);
  assert.equal(facts.combo_rate, 1.5);
  assert.equal(facts.pity_pulls, 80);
  assert.equal(facts.currency, '解谜弹');
  assert.equal(facts.five_star, '石中流火之谜');
  assert.deepEqual(facts.four_star, ['办公室之谜', '假真心之谜', '心跳率之谜']);
  // 官网只写到「基础/综合」，没有逐件概率表：不填、不猜
  const empty = parseSpPoolFacts('完整的概率请前往游戏内破幕界面查看');
  assert.equal(empty.base_rate, null);
  assert.equal(empty.combo_rate, null);
  assert.equal(empty.pity_pulls, null);
});

// ————————————————— 候选 —————————————————

test('silverpalace-site：「限时剧目」→ 限定角色池（UP=灰姑娘，结束时间已解析）', () => {
  const [cand] = parseSpPoolArticle(itemOf('33'), article('33'), FETCHED_AT);
  assert.ok(cand);
  assert.equal(cand.game_key, 'silverpalace');
  assert.equal(cand.pool_name, '蝼蚁的复仇');
  assert.equal(cand.pool_type, 'limited_character');
  assert.deepEqual(cand.characters, ['灰姑娘']);
  assert.equal(cand.start_at, null);
  assert.equal(cand.end_at, '2027-01-04T11:59:59+08:00');
  assert.equal(cand.published_at, '2026-12-14T10:00:00+08:00');
  assert.match(String(cand.evidence), /基础 0\.4% \/ 综合 1\.4% \/ 至多 100 次破幕/);
  assert.match(String(cand.note), /审视弹/);
  assert.match(String(cand.note), /start_at=null/);
  assert.equal(cand.source.id, 'silverpalace-site');
  assert.equal(cand.source.tier, 'L0');
  assert.match(String(cand.source.url), /\/home\/news_detail\?id=33/);
});

test('silverpalace-site：「限时独白」→ 动机池（不进 characters，类型记 other）', () => {
  const [cand] = parseSpPoolArticle(itemOf('35'), article('35'), FETCHED_AT);
  assert.equal(cand.pool_name, '她心、炉芯');
  assert.equal(cand.pool_type, 'other');
  assert.deepEqual(cand.characters, []);
  assert.equal(cand.end_at, '2027-01-04T11:59:59+08:00');
  assert.match(String(cand.note), /动机不是角色/);
});

test('silverpalace-site：非卡池公告 / 空正文一律不产出候选', () => {
  const gift = itemOf('32');
  assert.deepEqual(parseSpPoolArticle(gift, { data: { ...gift, content: '<p>礼包</p>' } }, FETCHED_AT), []);
  const pool = itemOf('33');
  assert.deepEqual(parseSpPoolArticle(pool, { data: { ...pool, content: '   ' } }, FETCHED_AT), []);
  assert.deepEqual(parseSpPoolTitle('「某池」限时剧目开场'), { name: '某池', kind: '剧目', rerun: false });
  assert.deepEqual(parseSpPoolTitle('「X」限时剧目复刻开场'), { name: 'X', kind: '剧目', rerun: true });
  assert.equal(parseSpPoolTitle('「拾星入夜」活动说明'), null);
});

// ————————————————— 采集 / 合并 —————————————————

test('silverpalace-site：离线采集（fixture）产出 2 条，只展开卡池公告', async () => {
  const cands = await collectSilverpalaceSite(offlineCtx());
  assert.equal(cands.length, 2);
  assert.deepEqual(cands.map((c) => c.pool_name), ['她心、炉芯', '蝼蚁的复仇']);
  assert.deepEqual(cands.map((c) => c.pool_type), ['other', 'limited_character']);
  for (const c of cands) assert.equal(c.source.id, 'silverpalace-site');
});

test('silverpalace-site：离线且无缓存 → 空结果 + 日志（不抛错、不编造）', async () => {
  const logs: string[] = [];
  const ctx = offlineCtx({ cacheDir: resolve(ROOT, 'data/fixtures/__none__'), log: (...a: unknown[]) => { logs.push(a.join(' ')); } });
  assert.deepEqual(await collectSilverpalaceSite(ctx), []);
  assert.ok(logs.some((l) => /公告列表不可用/.test(l)), '应记录列表不可用日志: ' + logs.join(' / '));
});

test('silverpalace-site：接入 resolver 后只展示角色池（动机池无 UP 角色被丢弃）', async () => {
  const cands = await collectSilverpalaceSite(offlineCtx());
  const { pools, warnings } = resolvePools(cands, { now: NOW });
  assert.equal(pools.length, 2);
  const charPool = pools.find((p) => p.pool_type === 'limited_character')!;
  assert.equal(charPool.pool_name, '蝼蚁的复仇');
  assert.deepEqual(charPool.characters, ['灰姑娘']);
  assert.equal(charPool.status, '进行中');
  assert.equal(charPool.days_remaining, 21);
  // data/char-names.json 里还没有白银之城的角色字典（coverage=0），resolver 按「字典覆盖不足」降级；
  // 角色本身是 L0 官方点名道姓，仍被保留（不会被名单校验误杀）。
  assert.equal(charPool.confidence, 'low');
  assert.ok(warnings.some((w) => /角色字典覆盖不足/.test(w)));

  const shownWarnings: string[] = [];
  const shown = visiblePools(pools, shownWarnings, 'silverpalace');
  assert.deepEqual(shown.map((p) => p.pool_name), ['蝼蚁的复仇']);
  assert.ok(warnings.concat(shownWarnings).some((w) => /丢弃无 UP 角色的卡池/.test(w)));
});
