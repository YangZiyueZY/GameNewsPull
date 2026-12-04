// 星布谷地「星海唤舟 / 奇兑」官方概率公示信源（id: planet-gacha，tier L0，games: ['petitplanet']）。
//
// 入口（公开 JSON，无签名、无登录、无 cookie）：
//   https://prod-gacha-public-cn-outer.hygxbgd.com/api/v1/gacha/public/activities?region=cn&lang=sc
// 字段口径（2026-12-04 实测 6 条）：
//   activity_id / version（0.95 / 1.0）/ base_pool_type（1=星海唤舟抽取，3=奇兑兑换）
//   probability_type（1=服饰套装，2=主题家具，3=服饰奇兑，4=家具奇兑）
//   contents[].activity_name = 官方池名（=「当季奇物」名）
//   contents[].content = 说明原文，首行是「YYYY-MM-DD HH:MM:SS UTC+8 ~ YYYY-MM-DD HH:MM:SS」期间
// 该作没有角色卡池：抽/兑的是外观物件，所以产出 CurioCandidate（奇物）而不是 PoolCandidate（角色池）。
import type { SourceContext } from '../../pools/types.ts';
import type { CurioCandidate, CurioKind, CurioChannel, CurioSource } from '../../curios/types.ts';
import { fetchJson, withSourceCache } from '../http.ts';
import { toCstIso } from '../../utils/datetime.ts';

const API = 'https://prod-gacha-public-cn-outer.hygxbgd.com/api/v1/gacha/public/activities?region=cn&lang=sc';
const PAGE = 'https://planet.mihoyo.com/news';
const ID = 'planet-gacha';
const EVIDENCE_MAX = 200;

/** 中文说明：把 base_pool_type / probability_type 归一成「方式 + 类型」 */
function classify(activity: any): { kind: CurioKind; channel: CurioChannel } {
  const pool = Number(activity?.base_pool_type);
  const prob = Number(activity?.probability_type);
  const channel: CurioChannel = pool === 3 ? 'exchange' : 'draw';
  let kind: CurioKind = 'other';
  if (prob === 1) kind = 'outfit';
  else if (prob === 2) kind = 'furniture';
  else if (prob === 3) kind = 'exchange_outfit';
  else if (prob === 4) kind = 'exchange_furniture';
  return { kind, channel };
}

/** 'YYYY-MM-DD HH:mm:ss'（官方原文是东八区钟面时间，只在前缀写 UTC+8）→ 东八区 ISO */
function cstFromWallClock(value: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2}):(\d{2})$/.exec(String(value).trim());
  if (!m) return null;
  const iso = m[1] + '-' + m[2] + '-' + m[3] + 'T' + m[4] + ':' + m[5] + ':' + m[6] + '+08:00';
  return Number.isFinite(Date.parse(iso)) ? iso : null;
}

/** 期间：取正文首行的「A ~ B」；解析不到一律 null（不猜） */
export function parsePeriod(content: string): { start_at: string | null; end_at: string | null } {
  const text = String(content ?? '');
  const m = /(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2})\s*(?:UTC\+8)?\s*~\s*(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2})/.exec(text);
  if (!m) return { start_at: null, end_at: null };
  const start = cstFromWallClock(m[1]);
  const end = cstFromWallClock(m[2]);
  // 起止只认成对的：一半解析失败就整体当未知，避免「有结束时间但没有开始时间」被算成进行中
  if (!start || !end || Date.parse(end) <= Date.parse(start)) return { start_at: null, end_at: null };
  return { start_at: start, end_at: end };
}

/** 纯解析：官方 JSON → 奇物候选（离线可测） */
export function parseGachaActivities(payload: any, fetchedAt: string, gameKey = 'petitplanet'): CurioCandidate[] {
  const list = payload?.data;
  if (!Array.isArray(list)) return [];
  const out: CurioCandidate[] = [];
  for (const activity of list) {
    const content = Array.isArray(activity?.contents) ? activity.contents[0] : null;
    const name = String(content?.activity_name ?? '').trim();
    if (!name) continue;                       // 没有官方池名就不产出，绝不按 id 造名字
    const body = String(content?.content ?? '');
    const period = parsePeriod(body);
    const { kind, channel } = classify(activity);
    out.push({
      game_key: gameKey,
      pool_name: name,
      kind,
      channel,
      items: [name],                            // 官方公示里「奇物名」即当期外观物件名
      version: activity?.version != null ? String(activity.version) : null,
      start_at: period.start_at,
      end_at: period.end_at,
      evidence: body.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, EVIDENCE_MAX) || null,
      note: null,
      source: { id: ID, tier: 'L0', url: API, fetched_at: fetchedAt },
    });
  }
  return out;
}

export const planetGachaSource: CurioSource = {
  id: ID,
  tier: 'L0',
  label: '星布谷地官方概率公示',
  games: ['petitplanet'],
  page: PAGE,
  async collect(ctx: SourceContext): Promise<CurioCandidate[]> {
    const payload = await withSourceCache(ctx, ID, () => fetchJson(API, { timeoutMs: 20_000 }));
    if (!payload) return [];
    return parseGachaActivities(payload, ctx.nowCst);
  },
};
