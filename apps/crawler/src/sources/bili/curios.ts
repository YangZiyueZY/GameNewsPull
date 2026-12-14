// B 站官方动态正文 →「当季奇物」（外观奖池）适配器（id: bili-dynamics-curios，tier L0，games: ['silverpalace']）。
//
// 为什么走奇物管线、不进 up_banners：
//   《白银之城》的付费抽取是「动机」（「限时独白」抽 5/4 星道具），不是角色卡池；外观奖池
//   「拾星入夜」抽的是马匹 / 角色外观 / 名片 / 头衔 / 画框 / 道具，同样没有角色。角色卡池的
//   语义核心是 characters[]，塞动机名会被 UP 人数上限与「无 UP 角色」两道守卫处理掉，塞假角色
//   则会污染 current_up_characters（前端「当期推荐」）。口径见 tests/curios-bili.test.ts 的守卫回归用例。
//
// 数据来源与 sources/bili/pools.ts 完全一致：本地 data/store.json 里抓取层已落盘的 dynamics.raw，
// 不发网络请求，离线重建（rebuild.ts）同样可用。
//
// 官方版式（2026-12-12 动态 1280815943397670935 实测）：
//   活动期间，侦探可使用「流光之钥」在「拾星入夜」中抽取获得马匹「夜驰」、…等奖品。
//   ◇【活动时间】
//   ◆  1.0版本更新后 ~ 2027年1月25日5:59:59（UTC+8）
//   ◇【奖池说明】
//   ◆  奖池包含以下奖励：马匹「夜驰」、…、《万物研究》精通篇*10、溯源的晶石书签*10
//
// 守卫（不猜、不编造，缺一条就不产出）：
//   ① 必须有池名锚点「在「X」中抽取」且正文含「珍宝彩蛋 / 有限奖池」——只有前者会把「抽奖送奖品」
//      这类活动动态误当奖池；
//   ② 必须有奖池清单（「奖池包含以下奖励：」优先，退化为「抽取获得…等奖品」）；清单为空不产出；
//   ③ 结束时间只认标了（UTC+8）/（北京时间）的绝对时刻；「服务器时间」等口径一律 end_at=null
//      并跳过该条（奇物没有时间就无法判断是否在售，宁可不显示空卡）。
//   起点「版本更新后 / 服务器开放后」是相对表述 → start_at=null + note（与卡池管线同一口径）。
import fs from 'node:fs';
import path from 'node:path';
import type { SourceContext } from '../../pools/types.ts';
import type { CurioCandidate, CurioSource } from '../../curios/types.ts';
import { dynamicTextFromRaw } from './pools.ts';

const ID = 'bili-dynamics-curios';
/** 覆盖的游戏：目前只有白银之城（乐元素）用「外观奖池」抽非角色内容 */
const GAMES = ['silverpalace'];
const PAGE = 'https://space.bilibili.com/3546879304403742/dynamic';
const EVIDENCE_MAX = 200;
/** 每个游戏最多产出几条（同名池只留最新一条，正常 1 条） */
const MAX_PER_GAME = 4;
/** 奖品清单上限：官方「珍宝彩蛋」10 枚，超出的基本是解析把整句切碎了 */
const MAX_ITEMS = 20;

const RELATIVE_START_RE = /(开服后|服务器开放后|版本更新后|更新维护后|维护结束后|维护后)/;
/** 池名锚点：正文必须写「在「X」中抽取」 */
const POOL_ANCHOR_RE = /在「([^「」\n]{2,20})」中抽取/;
/** 奖池性质锚点：官方把这种池子叫「有限奖池」，奖品叫「珍宝彩蛋」 */
const POOL_BONUS_RE = /(珍宝彩蛋|有限奖池)/;
/** 完整奖品清单（优先） */
const REWARD_LIST_RE = /奖池包含以下奖励[：:]\s*([^\n]+)/;
/** 退化路径：首句「抽取获得…等奖品」 */
const REWARD_SENTENCE_RE = /抽取获得([^。\n]+?)(?:等奖品|等奖励|。)/;
/** 绝对时刻：2027年1月25日5:59:59 */
const ABS_DATE_RE = /(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日\s*(\d{1,2})\s*[:：]\s*(\d{2})(?:\s*[:：]\s*(\d{2}))?/;
/** 时区可信标记：只认官方自己写了 UTC+8 / 北京时间的 */
const CST_MARK_RE = /(UTC\s*\+\s*0?8|GMT\s*\+\s*0?8|北京时间)/i;
const RANGE_RE = /^(.*?)(?:[~～]|\s[-—]\s)(.*)$/;

export interface CurioParseMeta {
  id: string;
  gameKey: string;
  publishedAt: string;
  url?: string | null;
  fetchedAt?: string | null;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/** 按东八区钟面时间构造 ISO（官方原文写的就是 UTC+8 钟面） */
function cstIso(y: number, mo: number, d: number, h: number, mi: number, s: number): string | null {
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) return null;
  const iso = y + '-' + pad2(mo) + '-' + pad2(d) + 'T' + pad2(h) + ':' + pad2(mi) + ':' + pad2(s) + '+08:00';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  // 反向校验：拒绝 2 月 30 日这类会被 Date 静默进位的日期
  const back = new Date(ms + 8 * 3_600_000).toISOString().slice(0, 10);
  if (back !== y + '-' + pad2(mo) + '-' + pad2(d)) return null;
  return iso;
}

/** 奖品清单单条清洗：「夜驰」→ 夜驰；马匹「夜驰」/《万物研究》精通篇*10 原样保留（官方措辞完整可读） */
export function cleanCurioItem(raw: string): string {
  let text = String(raw ?? '').trim();
  text = text.replace(/^[、,，;；:：\s]+/, '').replace(/[、,，;；\s]+$/, '');
  if (!text) return '';
  const pairs: Array<[string, string]> = [['「', '」'], ['『', '』'], ['《', '》']];
  for (const [open, close] of pairs) {
    if (text.length > 2 && text.startsWith(open) && text.endsWith(close)) {
      text = text.slice(1, -1).trim();
      break;
    }
  }
  return text;
}

/** 找「活动时间 / 开放时间」后面的那一行区间原文 */
export function findRangeLine(text: string): string | null {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  for (let i = 0; i < lines.length; i++) {
    if (!/(活动时间|开放时间|奖池时间)/.test(lines[i])) continue;
    for (let j = i; j < Math.min(i + 3, lines.length); j++) {
      const candidate = lines[j].replace(/^[◆◇✦●·\s:：]+/, '').trim();
      if (RANGE_RE.test(candidate)) return candidate;
    }
  }
  return null;
}

/** 区间原文 → 起止（起点相对表述一律 null；结束只认 UTC+8 绝对时刻） */
export function parseCurioRange(line: string): { start_at: string | null; end_at: string | null; relativeStart: boolean; trustedTz: boolean } {
  const m = line.match(RANGE_RE);
  if (!m) return { start_at: null, end_at: null, relativeStart: false, trustedTz: false };
  const left = m[1].trim();
  const right = m[2].trim();
  const trustedTz = CST_MARK_RE.test(right) || CST_MARK_RE.test(left);
  let end_at: string | null = null;
  const endMatch = right.match(ABS_DATE_RE);
  if (endMatch && trustedTz) {
    end_at = cstIso(+endMatch[1], +endMatch[2], +endMatch[3], +endMatch[4], +endMatch[5], endMatch[6] ? +endMatch[6] : 0);
  }
  const relativeStart = RELATIVE_START_RE.test(left);
  let start_at: string | null = null;
  const startMatch = left.match(ABS_DATE_RE);
  if (startMatch && !relativeStart) {
    start_at = cstIso(+startMatch[1], +startMatch[2], +startMatch[3], +startMatch[4], +startMatch[5], startMatch[6] ? +startMatch[6] : 0);
  }
  return { start_at, end_at, relativeStart, trustedTz };
}

/** 奖品清单：完整清单优先，退化为首句；清洗去重后返回 */
export function parseCurioItems(text: string): string[] {
  const lines = [text.match(REWARD_LIST_RE)?.[1], text.match(REWARD_SENTENCE_RE)?.[1]];
  for (const line of lines) {
    if (!line) continue;
    const items: string[] = [];
    for (const token of line.split(/[、,，;；]/)) {
      const item = cleanCurioItem(token);
      if (!item || item.length > 24) continue;
      if (items.indexOf(item) >= 0) continue;
      items.push(item);
      if (items.length >= MAX_ITEMS) break;
    }
    if (items.length) return items;
  }
  return [];
}

/**
 * 单条动态正文 → 奇物候选。
 * 只认白银之城「拾星入夜」这一版式；其它正文（含动机池「她心、炉芯」）一律返回 []。
 */
export function parseSilverpalaceCurioText(text: string, meta: CurioParseMeta): CurioCandidate[] {
  if (!text) return [];
  const anchor = text.match(POOL_ANCHOR_RE);
  if (!anchor) return [];
  if (!POOL_BONUS_RE.test(text)) return [];
  const poolName = anchor[1].trim();
  if (!poolName) return [];

  const items = parseCurioItems(text);
  if (!items.length) return [];              // 没有奖池清单就不是「有限奖池」，不产出空壳

  const rangeLine = findRangeLine(text);
  if (!rangeLine) return [];
  const range = parseCurioRange(rangeLine);
  // 没有可信的结束时刻就不产出：奇物没有期间无法判断在售状态，页面只会显示「时间待公布」
  if (!range.end_at) return [];

  const version = (text.match(/(\d+\.\d+)\s*版本更新后/)?.[1] ?? null);
  const eggCount = text.match(/(\d+)\s*枚「珍宝彩蛋」/)?.[1] ?? null;
  const noteParts = ['动态 ' + meta.id];
  if (range.relativeStart) noteParts.push('起点为「版本更新后」等相对表述，start_at=null');
  if (eggCount) noteParts.push('有限奖池：' + eggCount + ' 枚珍宝彩蛋，抽满 ' + eggCount + ' 次获得全部奖品');
  else noteParts.push('官方口径：有限奖池，抽满即获得池内全部奖品');

  return [{
    game_key: meta.gameKey,
    pool_name: poolName,
    // 枚举沿用 other（契约只登记 outfit / furniture / exchange_* / other），
    // 中文标签用官方措辞覆盖，避免把外观奖池误标成「当季奇物」或星布谷地的「星海唤舟」。
    kind: 'other',
    kind_name: '限时外观奖池',
    channel: 'draw',
    channel_name: poolName,
    items,
    version,
    start_at: range.start_at,
    end_at: range.end_at,
    evidence: [rangeLine, text.match(REWARD_LIST_RE)?.[0] ?? ''].filter(Boolean).join('；').slice(0, EVIDENCE_MAX),
    note: noteParts.join('；'),
    source: { id: ID, tier: 'L0', url: meta.url ?? null, fetched_at: meta.fetchedAt ?? null },
  }];
}

interface StoreLike {
  dynamics?: Array<{ id?: string | number; game_key?: string; published_at?: string; raw?: string; url?: string }>;
}

/** 单条动态 → 候选（按 game_key 选解析器；不匹配句式返回 []） */
export function parseCurioDynamic(
  dyn: { id: string; game_key: string; published_at: string; raw: string; url?: string | null },
  fetchedAt?: string,
): CurioCandidate[] {
  const text = dynamicTextFromRaw(dyn.raw);
  if (!text) return [];
  const meta: CurioParseMeta = {
    id: String(dyn.id),
    gameKey: dyn.game_key,
    publishedAt: dyn.published_at,
    url: dyn.url ?? null,
    fetchedAt: fetchedAt ?? null,
  };
  switch (dyn.game_key) {
    case 'silverpalace':
      return parseSilverpalaceCurioText(text, meta);
    default:
      return [];
  }
}

/** 从 store.json 的 dynamics 里解析全部奇物候选（新的动态优先，同名池只留最新一条） */
export function parseStoreCurios(store: StoreLike | null, fetchedAt?: string): CurioCandidate[] {
  const dynamics = store?.dynamics;
  if (!Array.isArray(dynamics)) return [];
  const out: CurioCandidate[] = [];
  const seen = new Set<string>();
  const perGame = new Map<string, number>();
  const sorted = dynamics
    .filter((d) => d && typeof d === 'object' && GAMES.indexOf(String(d.game_key ?? '')) >= 0)
    .sort((a, b) => String(b.published_at ?? '').localeCompare(String(a.published_at ?? '')));
  for (const dyn of sorted) {
    const gameKey = String(dyn.game_key ?? '');
    const cands = parseCurioDynamic({
      id: String(dyn.id ?? ''),
      game_key: gameKey,
      published_at: String(dyn.published_at ?? ''),
      raw: String(dyn.raw ?? ''),
      url: dyn.url ?? null,
    }, fetchedAt);
    for (const cand of cands) {
      const key = cand.game_key + '|' + cand.pool_name.trim();
      if (seen.has(key)) continue;
      const used = perGame.get(gameKey) ?? 0;
      if (used >= MAX_PER_GAME) break;
      seen.add(key);
      perGame.set(gameKey, used + 1);
      out.push(cand);
    }
  }
  return out;
}

export async function collectBiliCurios(ctx: SourceContext): Promise<CurioCandidate[]> {
  const storePath = path.join(ctx.dataDir, 'store.json');
  let store: StoreLike | null = null;
  try {
    if (!fs.existsSync(storePath)) {
      ctx.log('[curio:' + ID + '] 未找到 ' + storePath + '，返回空');
      return [];
    }
    store = JSON.parse(fs.readFileSync(storePath, 'utf8')) as StoreLike;
  } catch (e: any) {
    // 只读本地 store，不联网；读取失败也不编造
    ctx.log('[curio:' + ID + '] 读取 store.json 失败: ' + (e?.message ?? String(e)));
    return [];
  }
  const out = parseStoreCurios(store, ctx.nowCst);
  if (!out.length) ctx.log('[curio:' + ID + '] 未从动态正文解析出外观奖池');
  return out;
}

export const biliDynamicsCurioSource: CurioSource = {
  id: ID,
  tier: 'L0',
  label: 'B站官方动态正文（外观奖池）',
  games: GAMES,
  page: PAGE,
  collect: collectBiliCurios,
};

export default biliDynamicsCurioSource;
