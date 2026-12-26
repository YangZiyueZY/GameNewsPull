// 版本行（当前版本 / 下个节点 / 距离更新）回归测试。
// 覆盖：活动/演出/装扮名不当版本；前瞻/PV 日期不当版本开始时间；非数字版本需要官方以「版本」相称；
// days_to_next_version 只对应 next_version_at；版本未公布时用卡池节点自己的 days_to_next_node；无版本留空不猜。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

import { buildFeed, extractVersion } from '../apps/crawler/src/extract/feed.ts';
import { applyPoolsToFeed } from '../apps/crawler/src/pools/resolver.ts';
import type { ResolvedPool } from '../apps/crawler/src/pools/types.ts';
import type { NewsItem } from '../apps/crawler/src/extract/normalize.ts';
import { GAMES } from '../apps/crawler/config/games.ts';
import type { GameConfig } from '../apps/crawler/config/games.ts';
import { cstDayDiff } from '../apps/crawler/src/utils/datetime.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const NOW = Date.parse('2026-12-26T15:38:37+08:00');

let seq = 0;
function item(game_key: string, published_at: string, title: string, summary = '', type: NewsItem['type'] = 'dynamic'): NewsItem {
  seq += 1;
  return {
    id: 'T' + seq,
    game_key,
    game_name: game_key,
    type,
    title,
    summary,
    published_at,
    url: 'https://example.test/' + seq,
    images: [],
    source_mid: '0',
    source_name: '官方',
  };
}

function gameOf(key: string): GameConfig {
  const g = GAMES.find((x) => x.key === key);
  assert.ok(g, '缺少游戏配置 ' + key);
  return g!;
}

function pool(over: Partial<ResolvedPool>): ResolvedPool {
  return {
    id: 'test:pool',
    game_key: 'genshin',
    label: '活动祈愿',
    pool_name: '活动祈愿',
    pool_type: 'limited_character',
    pool_type_label: '限定角色',
    characters: ['兹白'],
    start_at: '2026-12-16T12:00:00+08:00',
    end_at: '2027-01-05T17:59:00+08:00',
    version: '7.3',
    status: '进行中',
    days_remaining: 10,
    confidence: 'high',
    sources: [{ id: 'bili-dynamics', tier: 'L0' }],
    note: null,
    source: 'bili-dynamics',
    ...over,
  };
}

// ————————————————— 活动 / 演出 / 装扮名不能冒充版本 —————————————————

test('原神：7.3 开始时间用 12-16 上线公告，不用 12-04 前瞻；暖冬活动不当下个版本', () => {
  const items = [
    item('genshin', '2026-12-02T12:00:00+08:00', '#原神# #原神7.3版本# #她所眷爱的世界# 特别节目预告', '《原神》7.3版本「她所眷爱的世界」前瞻特别节目将于12月4日晚20:00正式开启。'),
    item('genshin', '2026-12-04T20:55:00+08:00', '《原神》7.3版本「她所眷爱的世界」前瞻特别节目', '《原神》7.3版本「她所眷爱的世界」将于2026年12月16日上线。'),
    item('genshin', '2026-12-04T20:55:00+08:00', '《原神》7.3版本「她所眷爱的世界」活动汇总', '《原神》7.3版本「她所眷爱的世界」将于2026年12月16日上线。'),
    item('genshin', '2026-12-04T21:37:37+08:00', '#原神# #暖冬欢趣乐园游# 千星奇域活动即将开启~', '亲爱的旅行者，「暖冬欢趣乐园游」活动将于12月28日开启~'),
    item('genshin', '2026-12-08T12:05:00+08:00', '#原神# #原神7.3版本# 全新武器介绍', '「神铸赋形」祈愿将于12月16日7.3版本更新后开启。'),
  ];
  const st = extractVersion(items, 'genshin', NOW);
  assert.equal(st.current?.label, '7.3版本「她所眷爱的世界」');
  assert.equal(st.current?.firstAt, Date.parse('2026-12-16T12:00:00+08:00'));
  assert.equal(st.next, null, '暖冬活动不是下个版本');
  assert.equal(st.nextKind, null);
});

test('鸣潮/蓝色星原/终末地/明日方舟：快闪、篇章、装扮、演出、SideStory 都不是版本', () => {
  const ww = [
    item('wutheringwaves', '2026-12-11T21:00:00+08:00', '#鸣潮# #鸣潮4.0版本# #鸣潮永明的烬焰# 4.0版本前瞻', '《鸣潮》4.0版本「归于暮乡的旧痂」12月22日即将更新。'),
    item('wutheringwaves', '2026-12-23T19:00:48+08:00', '鸣潮｜「雨霁花时」系列周边情报公开！', '鸣潮「雨霁花时」主题快闪活动将于2026年12月26日开启！'),
    item('wutheringwaves', '2026-12-22T12:00:00+08:00', '《鸣潮：永明的烬焰》年度篇章开启', '《鸣潮：永明的烬焰》年度篇章将于12月22日正式开启。'),
  ];
  const wwSt = extractVersion(ww, 'wutheringwaves', NOW);
  assert.equal(wwSt.current?.label, '4.0版本「归于暮乡的旧痂」');
  assert.equal(wwSt.current?.firstAt, Date.parse('2026-12-22T12:00:00+08:00'));
  assert.equal(wwSt.next, null, '雨霁花时快闪 / 永明的烬焰篇章都不能当版本');

  const ap = [
    item('azurpromilia', '2026-12-08T18:00:00+08:00', '✦ 奇波装扮 | 星云伊欧·宵火巡游 ✦', '奇波装扮：「星云伊欧·宵火巡游」，将于2026年12月17日 更新后上架。'),
    item('azurpromilia', '2026-12-19T18:00:24+08:00', '奇波装扮 | 怯影之翼·寒夜冰晶', '星诞节限定奇波装扮：「怯影之翼·寒夜冰晶」，在售时间：2026年12月17日 更新后 - 2027年1月26日。'),
  ];
  assert.equal(extractVersion(ap, 'azurpromilia', NOW).current, null, '奇波装扮不是版本');

  const ef = [
    item('endfield', '2026-12-14T18:15:16+08:00', '「2027明日方舟：终末地终末回响专场演出-镌宇留声」', '「2027明日方舟：终末地终末回响专场演出-镌宇留声」将于【12月15日 19:00】正式开启。'),
    item('endfield', '2026-12-25T12:05:01+08:00', '明日方舟：终末地 一周年庆典主题快闪即将开启！', '明日方舟：终末地「1周年庆典」主题快闪活动将于2027年1月1日开启！'),
  ];
  assert.equal(extractVersion(ef, 'endfield', NOW).current, null, '演出 / 周年庆典快闪不是版本');

  const ak = [
    item('arknights', '2026-12-11T17:00:00+08:00', 'SideStory「未许之地」复刻即将开启', 'SideStory「未许之地」复刻即将于12月16日04:00开启！'),
    item('arknights', '2026-12-23T20:27:00+08:00', '「玲珑心愿」纪念活动即将开启', '「玲珑心愿」纪念活动将于12月23日开启，主题快闪同步进行。'),
  ];
  assert.equal(extractVersion(ak, 'arknights', NOW).current, null, 'SideStory / 纪念活动不是版本');
});

// ————————————————— 非数字版本 & 前瞻节目日期 —————————————————

test('终末地：当前版本取 11-25 上线语句；2.0 前瞻节目 12-29 不是版本上线日', () => {
  const items = [
    item('endfield', '2026-11-25T09:00:06+08:00', '「穿越甚大蘑境与你相逢」版本更新说明', '亲爱的管理员：欢迎来到全新版本「穿越甚大蘑境与你相逢」！'),
    item('endfield', '2026-11-25T12:00:00+08:00', '#明日方舟终末地# #穿越甚大蘑境与你相逢# 版本现已开启', '「穿越甚大蘑境与你相逢」版本将于11月25日上线！新干员【小刻】登场。'),
    item('endfield', '2026-12-24T15:01:51+08:00', '#明日方舟终末地# #苍白的终结者# 周年庆典&2.0版本前瞻特别节目', '《明日方舟：终末地》周年庆典&2.0版本前瞻特别节目即将于12月29日晚19:30播出。'),
  ];
  const st = extractVersion(items, 'endfield', NOW);
  assert.equal(st.current?.label, '「穿越甚大蘑境与你相逢」版本');
  assert.equal(st.current?.firstAt, Date.parse('2026-11-25T12:00:00+08:00'));
  assert.equal(st.next?.label, '2.0版本');
  assert.equal(st.nextRelease, null, '12-29 是前瞻节目时间，不是版本上线日');
});

test('绝区零：3.5 前瞻节目 12-30 不是上线日；版本名可补全', () => {
  const items = [
    item('zzz', '2026-11-20T19:40:00+08:00', '3.4版本「长日终尽」福利速递', '3.4版本「长日终尽」将于12月2日正式上线。'),
    item('zzz', '2026-12-25T12:00:13+08:00', '#绝区零# #在我们的时代里# 《绝区零》3.5版本「在我们的时代里」前瞻特别节目预告', '《绝区零》3.5版本「在我们的时代里」前瞻特别节目，将于12月30日 19:30正式开启！'),
  ];
  const st = extractVersion(items, 'zzz', NOW);
  assert.equal(st.current?.label, '3.4版本「长日终尽」');
  assert.equal(st.current?.firstAt, Date.parse('2026-12-02T12:00:00+08:00'));
  assert.equal(st.next?.label, '3.5版本「在我们的时代里」');
  assert.equal(st.nextRelease, null);
});

test('星布谷地：官方「沐雪季PV」的开启日才是奇季开始时间', () => {
  const items = [
    item('petitplanet', '2026-12-10T10:00:01+08:00', '《星布谷地》沐雪季PV | 冬日得闲时', '《星布谷地》「沐雪季」将于2026年12月11日 06:00:00 (UTC+8)正式开启！', 'video'),
    item('petitplanet', '2026-12-10T10:30:00+08:00', '「沐雪季」即将开启，你准备好了么？', '全新奇季「沐雪季 · 冬日得闲时」即将于 12月11日 06:00(UTC+8)温暖启程！'),
  ];
  const st = extractVersion(items, 'petitplanet', NOW);
  assert.equal(st.current?.label, '「沐雪季」版本');
  assert.equal(st.current?.firstAt, Date.parse('2026-12-11T12:00:00+08:00'));
});

// ————————————————— 新游首个版本用上线日锚定 —————————————————

test('蓝色星原 / 白银之城：首个版本用上线日锚定，不用 PV 日期', () => {
  const apItems = [
    item('azurpromilia', '2026-11-25T18:30:00+08:00', '星旅指南 | Vol.06', '「花会缘结之约」将在「星跃始动」版本期间开放。'),
    item('azurpromilia', '2026-11-26T09:30:01+08:00', '《蓝色星原：旅谣》公测版本PV | 星跃始动', '《蓝色星原：旅谣》11月26日正式公测！', 'video'),
  ];
  const ap = buildFeed(apItems, [gameOf('azurpromilia')], {}, { now: NOW }).data.games[0];
  assert.equal(ap.current_version, '「星跃始动」版本');
  assert.equal(ap.current_version_started_at, '2026-11-26T00:00:00+08:00');
  assert.equal(ap.next_version, '暂未公布');

  const spItems = [
    item('silverpalace', '2026-12-05T19:30:06+08:00', '《白银之城》1.0版本PV | 焚尽灰姑娘', '城市是一座熔炉，以欲望做薪柴。', 'video'),
    item('silverpalace', '2026-12-11T17:00:00+08:00', '特惠礼包上新一览', '1.0版本中，游戏内商店将会上架「启幕珍赏」。'),
  ];
  const sp = buildFeed(spItems, [gameOf('silverpalace')], {}, { now: NOW }).data.games[0];
  assert.equal(sp.current_version, '1.0版本「焚尽灰姑娘」');
  assert.equal(sp.current_version_started_at, '2026-12-14T11:00:00+08:00');
  assert.equal(sp.next_version, '暂未公布');
});

test('无版本号的游戏留空不猜（明日方舟 / 蔚蓝档案 / 碧蓝航线）', () => {
  for (const key of ['arknights', 'bluearchive', 'azurlane']) {
    const items = [
      item(key, '2026-12-16T16:00:00+08:00', '版本更新停机维护公告', '计划于2026年12月17日 14:00 进行维护更新。'),
      item(key, '2026-12-17T17:45:00+08:00', '维护更新已结束', '限时活动现已开启。'),
    ];
    const g = buildFeed(items, [gameOf(key)], {}, { now: NOW }).data.games[0];
    assert.equal(g.current_version, '版本资讯更新中');
    assert.equal(g.current_version_started_at, null);
    assert.equal(g.next_version, '暂未公布');
    assert.equal(g.next_version_at, null);
    assert.equal(g.days_to_next_version, null);
  }
});

// ————————————————— days 与目标同源 —————————————————

test('版本未公布：下个节点用卡池排期，距离更新不能写卡池天数', () => {
  const items = [
    item('genshin', '2026-12-02T12:00:00+08:00', '#原神# #原神7.3版本# 特别节目预告', '7.3版本特别节目预告。'),
    item('genshin', '2026-12-04T20:55:00+08:00', '《原神》7.3版本「她所眷爱的世界」活动汇总', '《原神》7.3版本「她所眷爱的世界」将于2026年12月16日上线。'),
  ];
  let feed: any = buildFeed(items, [gameOf('genshin')], {}, { now: NOW });
  feed = applyPoolsToFeed(feed, [pool({})], { now: NOW }).feed;
  const g = feed.data.games[0];
  assert.equal(g.next_version, '暂未公布');
  assert.equal(g.next_version_at, null);
  assert.equal(g.days_to_next_version, null, '版本未公布不能有距离更新天数');
  assert.equal(g.next_node_at, '2027-01-05T17:59:00+08:00');
  assert.match(g.next_node_label, /本期卡池结束/);
  assert.equal(g.days_to_next_node, cstDayDiff(NOW, Date.parse('2027-01-05T17:59:00+08:00')));
  assert.equal(g.days_to_next_node, 10);
});

test('版本号已公布但日期未公布：距离更新留空，节点天数独立', () => {
  const items = [
    item('hsr', '2026-12-11T20:15:02+08:00', '《崩坏：星穹铁道》4.8版本「来自胶卷的旅客」前瞻特别节目', '《崩坏：星穹铁道》4.8版本「来自胶卷的旅客」将于2026年12月23日上线。', 'video'),
    item('hsr', '2026-12-07T12:00:03+08:00', '#崩坏星穹铁道# #星穹铁道无名域# 无名域', '5.0版本角色预告栏目，将于12月12日与开拓者相见。'),
  ];
  let feed: any = buildFeed(items, [gameOf('hsr')], {}, { now: NOW });
  feed = applyPoolsToFeed(feed, [pool({ game_key: 'hsr', label: '角色活动跃迁', pool_name: '角色活动跃迁', version: '4.8', start_at: '2026-12-23T12:00:00+08:00', end_at: '2027-02-01T03:59:00+08:00' })], { now: NOW }).feed;
  const g = feed.data.games[0];
  assert.equal(g.current_version, '4.8版本「来自胶卷的旅客」');
  assert.equal(g.next_version, '5.0版本');
  assert.equal(g.next_version_at, null);
  assert.equal(g.days_to_next_version, null, '没有 next_version_at 就没有「距离更新」天数');
  assert.equal(g.next_node_at, '2027-02-01T03:59:00+08:00');
  assert.equal(g.days_to_next_node, 37);
});

test('下个版本有官方日期：days_to_next_version 与 next_version_at 一致，且不被卡池日期覆盖', () => {
  const items = [
    item('zzz', '2026-11-20T19:40:00+08:00', '3.4版本「长日终尽」福利速递', '3.4版本「长日终尽」将于12月2日正式上线。'),
    item('zzz', '2026-12-20T12:00:00+08:00', '3.5版本「在我们的时代里」版本更新预告', '3.5版本「在我们的时代里」将于2026年12月30日上线。'),
  ];
  let feed: any = buildFeed(items, [gameOf('zzz')], {}, { now: NOW });
  feed = applyPoolsToFeed(feed, [pool({ game_key: 'zzz', label: '代理人调频', pool_name: '代理人调频', version: '3.4', start_at: '2026-12-02T12:00:00+08:00', end_at: '2027-01-12T14:59:00+08:00' })], { now: NOW }).feed;
  const g = feed.data.games[0];
  assert.equal(g.next_version, '3.5版本「在我们的时代里」');
  assert.equal(g.next_version_kind, 'version');
  assert.equal(g.next_version_at, '2026-12-30T12:00:00+08:00');
  assert.equal(g.days_to_next_version, cstDayDiff(NOW, Date.parse('2026-12-30T12:00:00+08:00')));
  assert.equal(g.days_to_next_version, 4);
  assert.equal(g.next_node_at, '2027-01-12T14:59:00+08:00');
  assert.equal(g.days_to_next_node, 17, '卡池节点天数独立，不覆盖版本天数');
});

// ————————————————— 固定 now 的 13 款快照回归 —————————————————

test('13 款游戏固定 now=2026-12-26T15:38:37+08:00：版本行快照与语义自洽', () => {
  const fx = JSON.parse(readFileSync(resolve(ROOT, 'tests/fixtures/version-row.json'), 'utf8'));
  const feed = buildFeed(fx.items as NewsItem[], GAMES, {}, { now: fx.now });
  const byKey = new Map(feed.data.games.map((g: any) => [g.key, g]));
  const expected: Record<string, any> = {
    genshin: { cur: '7.3版本「她所眷爱的世界」', started: '2026-12-16T12:00:00+08:00', next: '暂未公布', nextAt: null, kind: null },
    zzz: { cur: '3.4版本「长日终尽」', started: '2026-12-02T12:00:00+08:00', next: '3.5版本「在我们的时代里」', nextAt: null, kind: 'version' },
    hsr: { cur: '4.8版本「来自胶卷的旅客」', started: '2026-12-23T12:00:00+08:00', next: '5.0版本', nextAt: null, kind: 'version' },
    petitplanet: { cur: '「沐雪季」版本', started: '2026-12-11T12:00:00+08:00', next: '暂未公布', nextAt: null, kind: null },
    nexusanima: { cur: '尚未上线', started: null, next: '待定档', nextAt: null, kind: null },
    arknights: { cur: '版本资讯更新中', started: null, next: '暂未公布', nextAt: null, kind: null },
    endfield: { cur: '「穿越甚大蘑境与你相逢」版本', started: '2026-11-25T12:00:00+08:00', next: '2.0版本', nextAt: null, kind: 'version' },
    wutheringwaves: { cur: '4.0版本「归于暮乡的旧痂」', started: '2026-12-22T12:00:00+08:00', next: '暂未公布', nextAt: null, kind: null },
    bluearchive: { cur: '版本资讯更新中', started: null, next: '暂未公布', nextAt: null, kind: null },
    azurpromilia: { cur: '「星跃始动」版本', started: '2026-11-26T00:00:00+08:00', next: '暂未公布', nextAt: null, kind: null },
    silverpalace: { cur: '1.0版本「焚尽灰姑娘」', started: '2026-12-14T11:00:00+08:00', next: '暂未公布', nextAt: null, kind: null },
    azurlane: { cur: '版本资讯更新中', started: null, next: '暂未公布', nextAt: null, kind: null },
    yh: { cur: '1.6版本「绯愿的终幕曲」', started: '2026-12-17T12:00:00+08:00', next: '2.0版本', nextAt: null, kind: 'version' },
  };
  for (const [key, exp] of Object.entries(expected)) {
    const g = byKey.get(key);
    assert.ok(g, '缺少游戏 ' + key);
    assert.equal(g.current_version, exp.cur, key + ' 当前版本');
    assert.equal(g.current_version_started_at, exp.started, key + ' 当前版本开始时间');
    assert.equal(g.next_version, exp.next, key + ' 下个节点/版本');
    assert.equal(g.next_version_at, exp.nextAt, key + ' 下个版本时间');
    assert.equal(g.next_version_kind, exp.kind, key + ' 下个版本类型');
    // 不变量：没有 next_version_at 就不能有 days_to_next_version
    if (g.next_version_at == null) assert.equal(g.days_to_next_version, null, key + ' 无日期时不得有距离更新天数');
    else assert.equal(g.days_to_next_version, cstDayDiff(fx.now, Date.parse(g.next_version_at)), key + ' 天数与 next_version_at 一致');
  }
  // 活动 / 演出 / 装扮 / 快闪名不得出现在版本行
  const forbidden = ['暖冬欢趣乐园游', '玲珑心愿', '终末回响', '星云伊欧', '雨霁花时', '永明的烬焰', '1周年庆典', '未许之地', '时间啊，向前', '雪山降临1101', '奇波装扮'];
  for (const g of feed.data.games as any[]) {
    for (const bad of forbidden) {
      assert.ok(!String(g.current_version).includes(bad), g.key + ' 当前版本不应包含 ' + bad);
      assert.ok(!String(g.next_version).includes(bad), g.key + ' 下个版本不应包含 ' + bad);
    }
  }
});
