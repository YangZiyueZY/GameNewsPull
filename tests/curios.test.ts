// 当季奇物（外观池）离线回归测试：星布谷地「星海唤舟 / 奇兑」官方概率公示 → feed.seasonal_curios。
// 只用 data/fixtures/sources/planet-gacha.json，不联网。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { parseGachaActivities, parsePeriod, planetGachaSource } from '../apps/crawler/src/sources/planet/gacha.ts';
import { applyCuriosToFeed, collectCurios } from '../apps/crawler/src/curios/apply.ts';
import { CURIO_SOURCES } from '../apps/crawler/src/curios/registry.ts';
import { buildFeed } from '../apps/crawler/src/extract/feed.ts';
import { GAMES } from '../apps/crawler/config/games.ts';
import type { SourceContext } from '../apps/crawler/src/pools/types.ts';

const NOW_ISO = '2026-12-04T22:00:00+08:00';
const NOW = Date.parse(NOW_ISO);
const payload = JSON.parse(fs.readFileSync('data/fixtures/sources/planet-gacha.json', 'utf8'));

test('parsePeriod：官方首行「A UTC+8 ~ B」→ 东八区 ISO；解析不到不猜', () => {
  assert.deepEqual(parsePeriod('2026-12-04 06:00:00 UTC+8 ~  2027-01-13 05:59:59<br>\n当季奇物…'), {
    start_at: '2026-12-04T06:00:00+08:00',
    end_at: '2027-01-13T05:59:59+08:00',
  });
  assert.deepEqual(parsePeriod('没有期间的正文'), { start_at: null, end_at: null });
  assert.deepEqual(parsePeriod('2026-13-40 06:00:00 ~ 2027-01-13 05:59:59'), { start_at: null, end_at: null });
});

test('parseGachaActivities：6 条官方公示 → 奇物候选（类型/方式/期间/版本）', () => {
  const got = parseGachaActivities(payload, NOW_ISO);
  assert.equal(got.length, 6);
  const byName = new Map(got.map((c) => [c.pool_name, c]));
  assert.equal(byName.get('寻梦星河')!.kind, 'outfit');
  assert.equal(byName.get('寻梦星河')!.channel, 'draw');
  assert.equal(byName.get('花野栖居')!.kind, 'furniture');
  assert.equal(byName.get('云摇晴空')!.kind, 'exchange_outfit');
  assert.equal(byName.get('云摇晴空')!.channel, 'exchange');
  assert.equal(byName.get('露芽星')!.kind, 'exchange_furniture');
  assert.equal(byName.get('乌有雨')!.version, '1.0');
  assert.equal(byName.get('寻梦星河')!.version, '0.95');
  assert.deepEqual(byName.get('寻梦星河')!.items, ['寻梦星河']);
  assert.equal(byName.get('寻梦星河')!.source.tier, 'L0');
  assert.equal(byName.get('寻梦星河')!.source.id, 'planet-gacha');
});

test('parseGachaActivities：没有活动名的条目直接跳过（不按 id 造名字）', () => {
  const got = parseGachaActivities({ data: [{ activity_id: 1, contents: [{ content: 'x' }] }] }, NOW_ISO);
  assert.deepEqual(got, []);
  assert.deepEqual(parseGachaActivities(null, NOW_ISO), []);
});

test('applyCuriosToFeed：写进 seasonal_curios，进行中按结束时间排序、天数按东八区日历日', () => {
  const feed = { data: { games: [{ key: 'petitplanet', game_name: '星布谷地', seasonal_curios: [] }] } };
  const candidates = parseGachaActivities(payload, NOW_ISO);
  const { feed: out, entries } = applyCuriosToFeed(feed, candidates, { now: NOW, sources: CURIO_SOURCES, stats: [{ id: 'planet-gacha', candidates: candidates.length, ok: true }] });
  const list = out.data.games[0].seasonal_curios;
  assert.equal(entries, 6);
  assert.equal(list.length, 6);
  assert.ok(list.every((c: any) => c.status === '进行中'));
  assert.ok(list.every((c: any) => c.confidence === 'high'));
  // 结束最早的（云摇晴空/露芽星/乌有雨 2027-01-05 05:59:59）排前
  assert.deepEqual(list.slice(0, 3).map((c: any) => c.pool_name), ['云摇晴空', '露芽星', '乌有雨']);
  assert.equal(list[0].kind_label, '服饰奇兑');
  assert.equal(list[0].channel_label, '奇兑');
  assert.equal(list[0].days_remaining, 32);   // 2026-12-04 → 2027-01-05 按日历日
});

test('applyCuriosToFeed：已结束的期次最多留 2 条', () => {
  const feed = { data: { games: [{ key: 'petitplanet', seasonal_curios: [] }] } };
  const candidates = parseGachaActivities(payload, NOW_ISO);
  const later = Date.parse('2027-03-01T00:00:00+08:00');
  const { feed: out } = applyCuriosToFeed(feed, candidates, { now: later, sources: CURIO_SOURCES, stats: [{ id: 'planet-gacha', candidates: 6, ok: true }] });
  const list = out.data.games[0].seasonal_curios;
  assert.equal(list.length, 2);
  assert.ok(list.every((c: any) => c.status === '已结束'));
});

test('applyCuriosToFeed：信源全挂时保留既有值，不把已有奇物清空', () => {
  const existing = [{ id: 'planet-gacha:寻梦星河', pool_name: '寻梦星河', kind_label: '服饰套装', items: ['寻梦星河'] }];
  const feed = { data: { games: [{ key: 'petitplanet', seasonal_curios: existing }] } };
  const { feed: out, warnings } = applyCuriosToFeed(feed, [], { now: NOW, sources: CURIO_SOURCES, stats: [{ id: 'planet-gacha', candidates: 0, ok: false, error: 'HTTP 502' }] });
  assert.deepEqual(out.data.games[0].seasonal_curios, existing);
  assert.ok(warnings.some((w) => w.includes('保留既有 seasonal_curios')));
});

test('applyCuriosToFeed：信源成功但确实没有在售奇物 → 置空并告警', () => {
  const feed = { data: { games: [{ key: 'petitplanet', seasonal_curios: [{ id: 'x', pool_name: '旧' }] }] } };
  const { feed: out, warnings } = applyCuriosToFeed(feed, [], { now: NOW, sources: CURIO_SOURCES, stats: [{ id: 'planet-gacha', candidates: 0, ok: true }] });
  assert.deepEqual(out.data.games[0].seasonal_curios, []);
  assert.ok(warnings.some((w) => w.includes('seasonal_curios 置空')));
});

test('applyCuriosToFeed：没有登记奇物信源的游戏保持原样', () => {
  const feed = { data: { games: [{ key: 'genshin', current_up_characters: ['兹白'] }] } };
  const { feed: out } = applyCuriosToFeed(feed, parseGachaActivities(payload, NOW_ISO), { now: NOW, sources: CURIO_SOURCES, stats: [{ id: 'planet-gacha', candidates: 6, ok: true }] });
  assert.equal(out.data.games[0].seasonal_curios, undefined);
  assert.deepEqual(out.data.games[0].current_up_characters, ['兹白']);
});

test('collectCurios：单源失败不影响统计，且给出告警', async () => {
  const ctx: SourceContext = {
    now: NOW, nowCst: NOW_ISO, cacheDir: 'data/source-cache', offline: true, dataDir: 'data', log: () => {},
  };
  const broken = { id: 'broken', tier: 'L0' as const, label: '坏源', games: ['petitplanet'], page: 'https://example.com', collect: async () => { throw new Error('boom'); } };
  const result = await collectCurios(ctx, [broken]);
  assert.equal(result.stats[0].ok, false);
  assert.match(result.stats[0].error ?? '', /boom/);
  assert.equal(result.candidates.length, 0);
  assert.ok(result.warnings.some((w) => w.includes('抓取失败')));
});

test('buildFeed：seasonal_curios 默认 []（老游戏不受影响，前端整块隐藏）', () => {
  const feed = buildFeed([], GAMES, {}, { now: NOW });
  for (const g of feed.data.games) {
    assert.deepEqual(g.seasonal_curios, [], g.key + ' 应有空的 seasonal_curios');
  }
});

test('registry：星布谷地的奇物信源注册为 L0 且指向官方公示接口', () => {
  assert.ok(CURIO_SOURCES.some((s) => s.id === 'planet-gacha'));
  assert.equal(planetGachaSource.tier, 'L0');
  assert.ok(planetGachaSource.games.includes('petitplanet'));
});
