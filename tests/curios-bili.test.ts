// 白银之城「拾星入夜」外观奖池：B 站官号正文 → 当季奇物（seasonal_curios）离线回归测试。
// 只用 data/fixtures/sources/bili-silverpalace-curios.json（从 data/store.json 的真实动态裁剪），不联网。
//
// 同时固化一条口径结论：付费抽取「限时独白」（动机）**不能**进 up_banners——
// 动机不是角色，塞角色名会被 UP 人数上限整条丢弃，侥幸塞进 2 个又会污染 current_up_characters。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  parseStoreCurios,
  parseSilverpalaceCurioText,
  parseCurioItems,
  parseCurioRange,
  cleanCurioItem,
  biliDynamicsCurioSource,
  collectBiliCurios,
} from '../apps/crawler/src/sources/bili/curios.ts';
import { dynamicTextFromRaw } from '../apps/crawler/src/sources/bili/pools.ts';
import { applyCuriosToFeed } from '../apps/crawler/src/curios/apply.ts';
import { CURIO_SOURCES } from '../apps/crawler/src/curios/registry.ts';
import { resolvePools, visiblePools, currentUpCharacters } from '../apps/crawler/src/pools/resolver.ts';
import { loadCharBook } from '../apps/crawler/src/pools/roster.ts';
import type { PoolCandidate } from '../apps/crawler/src/pools/types.ts';
import type { SourceContext } from '../apps/crawler/src/pools/types.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE = resolve(ROOT, 'data/fixtures/sources/bili-silverpalace-curios.json');
const fixture = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
const BOOK = loadCharBook(resolve(ROOT, 'data'));

/** 统一「当前时间」：2026-12-14 12:55（东八区，公测首日中午） */
const NOW_ISO = '2026-12-14T12:55:00+08:00';
const NOW = Date.parse(NOW_ISO);

const dyn = (id: string) => fixture.data.dynamics.find((d: any) => d.id === id);
const textOf = (id: string) => dynamicTextFromRaw(dyn(id).raw);
const metaOf = (id: string) => ({ id, gameKey: 'silverpalace', publishedAt: dyn(id).published_at, url: dyn(id).url });
const STAR_ID = '1280815943397670935';     // 「拾星入夜」活动说明
const MOTIVE_ID = '1280777288723464217';   // 「她心、炉芯」限时独白（动机池）

// ————————————————————————— 解析：拾星入夜 —————————————————————————

test('parseSilverpalaceCurioText：拾星入夜 → 10 枚奖品 / 结束时刻 / 起点相对 / 版本 1.0', () => {
  const got = parseSilverpalaceCurioText(textOf(STAR_ID), metaOf(STAR_ID));
  assert.equal(got.length, 1);
  const c = got[0];
  assert.equal(c.game_key, 'silverpalace');
  assert.equal(c.pool_name, '拾星入夜');
  assert.equal(c.kind, 'other');
  assert.equal(c.kind_name, '限时外观奖池');
  assert.equal(c.channel, 'draw');
  assert.equal(c.channel_name, '拾星入夜');
  // 官方「奖池包含以下奖励：」是完整清单：10 枚珍宝彩蛋
  assert.equal(c.items.length, 10);
  assert.ok(c.items.includes('马匹「夜驰」'), '奖品应保留官方措辞');
  assert.ok(c.items.includes('角色外观「魔法一夜」'));
  assert.ok(c.items.includes('溯源的晶石书签*10'));
  assert.equal(c.version, '1.0');
  // 「1.0版本更新后」是相对起点：不猜，置 null
  assert.equal(c.start_at, null);
  assert.equal(c.end_at, '2027-01-25T05:59:59+08:00');
  assert.equal(c.source.id, 'bili-dynamics-curios');
  assert.equal(c.source.tier, 'L0');
  assert.equal(c.source.url, 'https://www.bilibili.com/opus/' + STAR_ID);
  assert.match(String(c.note), /有限奖池：10 枚珍宝彩蛋/);
  assert.match(String(c.evidence), /2027年1月25日/);
});

test('parseSilverpalaceCurioText：动机池「她心、炉芯」正文不产出奇物（动机不是外观）', () => {
  const text = textOf(MOTIVE_ID);
  assert.match(text, /限时独白/, 'fixture 里应是动机池正文');
  assert.deepEqual(parseSilverpalaceCurioText(text, metaOf(MOTIVE_ID)), []);
});

test('守卫：缺「珍宝彩蛋 / 有限奖池」锚点、缺奖池清单、时区不可信 → 一律不产出', () => {
  const base = textOf(STAR_ID);
  // ① 只有「在「X」中抽取」但没有「珍宝彩蛋 / 有限奖池」：普通抽奖活动不能被当成外观奖池
  const noBonus = base.replace(/珍宝彩蛋/g, '奖品').replace(/有限奖池/g, '抽奖活动');
  assert.deepEqual(parseSilverpalaceCurioText(noBonus, metaOf(STAR_ID)), []);
  // ② 没有奖池清单 → 空壳不产出
  const noItems = base.replace(/奖池包含以下奖励：[^\n]+/, '').replace(/抽取获得[^。\n]+等奖品/, '');
  assert.deepEqual(parseSilverpalaceCurioText(noItems, metaOf(STAR_ID)), []);
  // ③ 时间没写 UTC+8（只写「服务器时间」）→ 结束时刻不可信，不产出（与动机池正文同一口径）
  const serverTz = base.replace('（UTC+8）', '（服务器时间）');
  assert.deepEqual(parseSilverpalaceCurioText(serverTz, metaOf(STAR_ID)), []);
});

test('parseCurioRange / parseCurioItems / cleanCurioItem：期间与奖品清洗', () => {
  assert.deepEqual(parseCurioRange('1.0版本更新后 ~ 2027年1月25日5:59:59（UTC+8）'), {
    start_at: null, end_at: '2027-01-25T05:59:59+08:00', relativeStart: true, trustedTz: true,
  });
  assert.deepEqual(parseCurioRange('2026年12月14日11:00 ~ 2027年1月25日5:59:59（UTC+8）').start_at, '2026-12-14T11:00:00+08:00');
  // 非法日期（2 月 30 日）不许被 Date 静默进位
  assert.equal(parseCurioRange('1.0版本更新后 ~ 2027年2月30日5:59:59（UTC+8）').end_at, null);
  assert.deepEqual(parseCurioItems('奖池包含以下奖励：「夜驰」、《万物研究》精通篇*10、审视弹*10、审视弹*10'), ['夜驰', '《万物研究》精通篇*10', '审视弹*10']);
  assert.equal(cleanCurioItem('「夜驰」'), '夜驰');
  assert.equal(cleanCurioItem('马匹「夜驰」'), '马匹「夜驰」', '混合措辞原样保留，别把「马匹」这类前缀吃掉');
});

// ————————————————————————— store → 候选 —————————————————————————

test('parseStoreCurios：三条动态只出 1 条（动机池 / 无关正文被跳过）', () => {
  const got = parseStoreCurios(fixture.data, NOW_ISO);
  assert.equal(got.length, 1);
  assert.equal(got[0].pool_name, '拾星入夜');
  assert.deepEqual(parseStoreCurios(null, NOW_ISO), []);
  assert.deepEqual(parseStoreCurios({ dynamics: [] }, NOW_ISO), []);
});

test('collectBiliCurios：读本地 store.json；文件缺失时返回空且不编造', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-curio-'));
  fs.writeFileSync(path.join(dir, 'store.json'), JSON.stringify(fixture.data));
  const logs: string[] = [];
  const ctx: SourceContext = { now: NOW, nowCst: NOW_ISO, cacheDir: dir, offline: true, dataDir: dir, log: (m: string) => logs.push(m) };
  const got = await collectBiliCurios(ctx);
  assert.equal(got.length, 1);
  assert.equal(got[0].pool_name, '拾星入夜');

  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-curio-empty-'));
  const ctx2: SourceContext = { now: NOW, nowCst: NOW_ISO, cacheDir: empty, offline: true, dataDir: empty, log: (m: string) => logs.push(m) };
  assert.deepEqual(await collectBiliCurios(ctx2), []);
  assert.ok(logs.some((l) => l.includes('未找到')));
});

// ————————————————————————— 写回 feed —————————————————————————

test('applyCuriosToFeed：拾星入夜写进 seasonal_curios（官方措辞标签 + 进行中 + 剩余天数）', () => {
  const feed = { data: { games: [{ key: 'silverpalace', game_name: '白银之城', stage: 'live', seasonal_curios: [] }] } };
  const candidates = parseStoreCurios(fixture.data, NOW_ISO);
  const { feed: out, entries, warnings } = applyCuriosToFeed(feed, candidates, {
    now: NOW,
    sources: CURIO_SOURCES,
    stats: [{ id: 'bili-dynamics-curios', candidates: candidates.length, ok: true }, { id: 'planet-gacha', candidates: 6, ok: true }],
  });
  assert.equal(entries, 1);
  assert.deepEqual(warnings, []);
  const list = (out.data!.games as any[])[0].seasonal_curios;
  assert.equal(list.length, 1);
  const entry = list[0];
  assert.equal(entry.pool_name, '拾星入夜');
  // 枚举仍是 other（公开契约不加值），标签用官方措辞覆盖：
  // 不能显示成星布谷地的「星海唤舟」，也不该把外观奖池标成「当季奇物」与板块标题重复
  assert.equal(entry.kind, 'other');
  assert.equal(entry.kind_label, '限时外观奖池');
  assert.equal(entry.channel_label, '拾星入夜');
  assert.equal(entry.confidence, 'high', 'L0 官方一手 → high');
  assert.equal(entry.status, '进行中');
  assert.equal(entry.days_remaining, 42);
  assert.equal(entry.end_at, '2027-01-25T05:59:59+08:00');
  assert.equal(entry.items.length, 10);
  assert.equal(entry.id, 'bili-dynamics-curios:拾星入夜');
  // 奇物不参与角色口径
  assert.equal((out.data!.games as any[])[0].current_up_characters, undefined);
});

test('registry：白银之城外观奖池信源已登记，且只覆盖 silverpalace', () => {
  const source = CURIO_SOURCES.find((s) => s.id === 'bili-dynamics-curios');
  assert.ok(source, 'CURIO_SOURCES 应登记 bili-dynamics-curios');
  assert.equal(source!.tier, 'L0');
  assert.deepEqual(source!.games, ['silverpalace']);
  assert.equal(biliDynamicsCurioSource.id, 'bili-dynamics-curios');
  // 星布谷地那条不受影响
  assert.ok(CURIO_SOURCES.some((s) => s.id === 'planet-gacha'));
});

// ————————————————————————— 口径回归：动机池为什么不能进 up_banners —————————————————————————

function motiveCandidate(characters: string[]): PoolCandidate {
  return {
    game_key: 'silverpalace',
    pool_name: '她心、炉芯',
    pool_type: 'limited_character',
    characters,
    start_at: null,
    end_at: '2027-01-04T11:59:59+08:00',
    version: null,
    period: null,
    evidence: null,
    note: null,
    source: { id: 'bili-dynamics', tier: 'L0' },
  };
}

test('口径：动机池塞进 up_banners 会被守卫整条丢弃（UP 人数上限 / 无 UP 角色）', () => {
  // ① 官方 4 个动机名当角色 → 超过未登记游戏的 UP 上限（默认 2 人）→ 整条候选丢弃
  const four = resolvePools([motiveCandidate(['石中流火之谜', '办公室之谜', '假真心之谜', '心跳率之谜'])], { now: NOW, roster: BOOK });
  assert.equal(four.pools.length, 0, '4 个动机名会被 UP 上限整条丢弃');
  assert.ok(four.warnings.some((w) => /UP 角色 4 人超过上限 2/.test(w)), 'health 里应留痕');

  // ② 不塞角色（诚实地 characters=[]）→ 被「无 UP 角色的卡池」守卫丢弃
  const none = resolvePools([motiveCandidate([])], { now: NOW, roster: BOOK });
  assert.equal(visiblePools(none.pools, [], 'silverpalace').length, 0, '没有角色就上不了页面');

  // ③ 侥幸只塞 2 个 → 能上页面，但动机名会被当成「当期 UP 角色」，污染前端「当期推荐」
  const two = resolvePools([motiveCandidate(['石中流火之谜', '办公室之谜'])], { now: NOW, roster: BOOK });
  assert.deepEqual(currentUpCharacters(two.pools), ['石中流火之谜', '办公室之谜'],
    '这条断言是反面证据：塞角色能绕过守卫，但会把动机当成角色推给用户');
});
