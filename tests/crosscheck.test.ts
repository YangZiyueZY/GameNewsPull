// 交叉验证（scripts/crosscheck.ts）离线回归测试：只用 data/fixtures/sources 的裁剪快照，不联网。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  cstIso,
  cstDay,
  extractDayClaims,
  buildCrosscheckReport,
} from '../apps/crawler/src/extract/verify.ts';
import {
  parseByKind,
  parseMihoyoCms,
  parseHtmlMeta,
  parseItunes,
  parseMediawikiRecent,
  parseHtmlList,
  parseRss,
} from '../apps/crawler/src/sources/crosscheck/parsers.ts';
import { CROSSCHECK_SOURCES } from '../apps/crawler/config/crosscheck.ts';

const NOW = '2026-12-04T13:45:00+08:00';
const FIX = 'data/fixtures/sources';
const read = (name: string) => fs.readFileSync(FIX + '/' + name, 'utf8');
const readJson = (name: string) => JSON.parse(read(name));
const src = (id: string) => CROSSCHECK_SOURCES.find((s) => s.id === id)!;

test('cstIso：东八区无时区串与 ISO 都归一成 +08:00', () => {
  assert.equal(cstIso('2026-12-03 18:21:31'), '2026-12-03T18:21:31+08:00');
  assert.equal(cstIso('2026-11-30T08:00:00Z'), '2026-11-30T16:00:00+08:00');
  assert.equal(cstIso(''), null);
  assert.equal(cstIso(null), null);
  assert.equal(cstDay('2026-11-30T08:00:00Z'), '2026-11-30');
});

test('extractDayClaims：只认档期语气，维护/活动日期不算上线日', () => {
  const ok = extractDayClaims('公测定档PV | 《星布谷地》12月4日全球上线！', '2026-10-30T10:00:00+08:00');
  assert.deepEqual(ok.map((c) => c.day), ['2026-12-04']);
  const notRelease = extractDayClaims('「遇见好星友」测试资格传递活动开启（9月20日更新）', '2026-09-19T09:00:00+08:00');
  assert.deepEqual(notRelease, []);
  // 测试档期不是上线日（游民星空历史稿：「米哈游生活模拟新游测试定档！11月7日开启」）
  assert.deepEqual(extractDayClaims('米哈游生活模拟新游测试定档！11月7日开启', '2025-10-20T00:00:00+08:00'), []);
  // 同一句里写明「公测」则保留
  assert.deepEqual(
    extractDayClaims('连接测试结束，12月4日正式公测', '2026-11-01T00:00:00+08:00').map((c) => c.day),
    ['2026-12-04'],
  );
  // 跨年：12 月看到「1 月 5 日」应落到次年
  assert.deepEqual(
    extractDayClaims('1月5日正式上线', '2026-12-04T00:00:00+08:00').map((c) => c.day),
    ['2027-01-05'],
  );
});

test('米哈游官网 CMS：条目按创建时间倒序，且从标题解析出上线日', () => {
  const parsed = parseMihoyoCms(readJson('planet-cms.json'), src('planet-cms'), NOW);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.items.length, 6);
  assert.equal(parsed.items[0].at, '2026-12-03T18:21:31+08:00');
  assert.deepEqual(parsed.claims.filter((c) => c.field === 'release').map((c) => c.value), ['2026-12-04']);
  assert.equal(parsed.claims[0].url, 'https://planet.mihoyo.com/news?tab=0&detail=167134');
});

test('官网 meta：拿到 1.0 版本「沐雪季」12 月 11 日与公测日', () => {
  const parsed = parseHtmlMeta(read('planet-hoyo.html'), src('planet-hoyo'), NOW);
  assert.equal(parsed.ok, true);
  const next = parsed.claims.find((c) => c.field === 'next_version')!;
  assert.equal(next.value, '1.0 版本「沐雪季：冬日得闲时」');
  assert.equal(next.at, '2026-12-11T00:00:00+08:00');
  assert.deepEqual(parsed.claims.filter((c) => c.field === 'release').map((c) => c.value), ['2026-12-04']);
});

test('App Store：上架日按 14 天容差，并给出评分信息', () => {
  const parsed = parseItunes(readJson('itunes-petitplanet.json'), src('appstore-cn'), NOW);
  assert.equal(parsed.ok, true);
  const release = parsed.claims.find((c) => c.field === 'release')!;
  assert.equal(release.value, '2026-11-30');
  assert.equal(release.toleranceDays, 14);
  assert.match(parsed.claims.find((c) => c.field === 'rating')!.value, /^4\.\d+ \/ \d+ 条$/);
});

test('未上架时 resultCount=0 记失败而不是猜测', () => {
  const parsed = parseItunes({ resultCount: 0, results: [] }, src('appstore-cn'), NOW);
  assert.equal(parsed.ok, false);
  assert.match(parsed.error ?? '', /resultCount=0/);
});

test('bwiki recentchanges 与游民星空列表页都能解析出条目', () => {
  const bw = parseMediawikiRecent(readJson('bwiki-xbgd-recent.json'), src('bwiki-xbgd'));
  assert.equal(bw.ok, true);
  assert.equal(bw.items.length, 8);
  assert.ok(bw.items.every((i) => !!i.at));

  const gs = parseHtmlList(read('gamersky-xbgd.html'), src('gamersky-xbgd'), NOW);
  assert.equal(gs.ok, true);
  assert.ok(gs.items.length >= 8);
  // 列表页同一篇稿子可能有多个入口 → 同一天会重复主张，去重由 buildCrosscheckReport 负责
  assert.deepEqual([...new Set(gs.claims.filter((c) => c.field === 'release').map((c) => c.value))], ['2026-12-04']);
  assert.equal(new Set(gs.items.map((i) => i.url)).size, gs.items.length, '同一 URL 不应重复入列');
});

test('RSS：全站 feed 按游戏名过滤，取 pubDate 为条目时间', () => {
  const xml = '<?xml version="1.0"?><rss><channel>' +
    '<item><title>米哈游《星布谷地》公测前瞻</title><link>https://www.yystv.cn/p/1</link><pubDate>Thu, 03 Dec 2026 13:10:00 +0800</pubDate></item>' +
    '<item><title>无关的游戏新闻</title><link>https://www.yystv.cn/p/2</link><pubDate>Wed, 02 Dec 2026 10:00:00 +0800</pubDate></item>' +
    '</channel></rss>';
  const parsed = parseRss(xml, src('yystv-rss'), ['星布谷地', 'Petit Planet']);
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.items[0].at, '2026-12-03T13:10:00+08:00');
});

test('parseByKind 按登记的 kind 分派（未知类型给错误而不是抛错）', () => {
  const parsed = parseByKind(src('planet-cms'), readJson('planet-cms.json'), NOW);
  assert.equal(parsed.source_id, 'planet-cms');
  const bad = parseByKind({ ...src('planet-cms'), kind: 'nope' as any }, {}, NOW);
  assert.equal(bad.ok, false);
  assert.match(bad.error ?? '', /未知信源类型/);
});

// ——————————————————————— 裁决 ———————————————————————

const feedWith = (over: any = {}) => ({
  data: {
    games: [{
      key: 'petitplanet', game_name: '星布谷地',
      release: { date: '2026-12-04T00:00:00+08:00', label: '2026 年 12 月 4 日全球公测' },
      next_version: '暂未公布', next_version_at: null,
      ...over,
    }],
  },
  news: [{ game_key: 'petitplanet', published_at: '2026-12-04T12:00:00+08:00', title: '今天，向星布谷地出发！' }],
});

function parseAll(nowIso = NOW) {
  return [
    parseMihoyoCms(readJson('planet-cms.json'), src('planet-cms'), nowIso),
    parseHtmlMeta(read('planet-hoyo.html'), src('planet-hoyo'), nowIso),
    parseItunes(readJson('itunes-petitplanet.json'), src('appstore-cn'), nowIso),
    parseMediawikiRecent(readJson('bwiki-xbgd-recent.json'), src('bwiki-xbgd')),
    parseHtmlList(read('gamersky-xbgd.html'), src('gamersky-xbgd'), nowIso),
    parseRss(read('yystv-rss.xml'), src('yystv-rss'), ['星布谷地']),
  ];
}

test('裁决：上线日四源一致 → agree，无冲突', () => {
  const report = buildCrosscheckReport(feedWith(), parseAll(), CROSSCHECK_SOURCES, NOW);
  const game = report.games[0];
  assert.equal(game.key, 'petitplanet');
  const release = game.checks.find((c) => c.field === 'release')!;
  assert.equal(release.status, 'agree');
  assert.ok(release.claims.length >= 3);
  assert.equal(report.conflicts, 0);
  assert.equal(report.ok, true);
});

test('裁决：feed 上线日与官网/垂媒不一致 → conflict', () => {
  const report = buildCrosscheckReport(feedWith({ release: { date: '2026-12-10T00:00:00+08:00' } }), parseAll(), CROSSCHECK_SOURCES, NOW);
  const release = report.games[0].checks.find((c) => c.field === 'release')!;
  assert.equal(release.status, 'conflict');
  assert.equal(report.ok, false);
  assert.ok(report.conflicts >= 1);
});

test('裁决：feed 写「暂未公布」但官网已公布 1.0 版本 → feed_behind（不是冲突）', () => {
  const report = buildCrosscheckReport(feedWith(), parseAll(), CROSSCHECK_SOURCES, NOW);
  const next = report.games[0].checks.find((c) => c.field === 'next_version')!;
  assert.equal(next.status, 'feed_behind');
  assert.match(next.note ?? '', /官方已公布下个版本档期/);
  assert.equal(report.ok, true, 'feed_behind 不该判为冲突');
  assert.equal(report.feed_behind, 1);
});

test('裁决：feed 的下一版本日期与官网一致 → agree', () => {
  const report = buildCrosscheckReport(
    feedWith({ next_version: '1.0 版本「沐雪季：冬日得闲时」', next_version_at: '2026-12-11T05:00:00+08:00' }),
    parseAll(), CROSSCHECK_SOURCES, NOW,
  );
  const next = report.games[0].checks.find((c) => c.field === 'next_version')!;
  assert.equal(next.status, 'agree');
});

test('裁决：资讯新鲜度只比「能代表发布时间」的源，活跃度源只写提示', () => {
  const report = buildCrosscheckReport(feedWith(), parseAll(), CROSSCHECK_SOURCES, NOW);
  const game = report.games[0];
  const news = game.checks.find((c) => c.field === 'news')!;
  // feed 最新 12-04 12:00；CMS 12-03、App Store 12-01、游民 12-01 都更早 → agree
  assert.equal(news.status, 'agree');
  assert.ok(!news.claims.some((c) => c.source_id === 'bwiki-xbgd'), 'bwiki 是编辑时间，不该进新鲜度比较');
  assert.ok(game.notes.some((n) => n.includes('bwiki')), 'bwiki 应作为活跃度提示出现在 notes');
});

test('裁决：没有登记信源的游戏不进报告（避免 13 款游戏全刷「无数据」）', () => {
  const feed = { data: { games: [{ key: 'genshin', game_name: '原神', release: { date: null }, next_version: '暂未公布' }] }, news: [] };
  const report = buildCrosscheckReport(feed, [], CROSSCHECK_SOURCES, NOW);
  assert.equal(report.games.length, 0);
});
