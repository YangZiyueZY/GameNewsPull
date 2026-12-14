// 当季奇物管线：信源 → 候选 → 状态裁决 → 写回 feed.data.games[].seasonal_curios。
// 与卡池管线（pipeline/banners.ts）并列但独立：
//   · 奇物没有角色，不参与 current_up_characters；
//   · 单游戏多信源时按「起止时间更具体者优先」合并（同名同期的候选只保留一条）；
//   · 拿不到数据时保留既有字段并告警，绝不把已有奇物清空成「没有卡池」的错觉。
import type { SourceContext, SourceRef } from '../pools/types.ts';
import type { CurioCandidate, CurioEntry, CurioSource, CurioSourceStats } from './types.ts';
import { CURIO_CHANNEL_LABEL, CURIO_KIND_LABEL } from './types.ts';
import { cstDayDiff, toCstIso } from '../utils/datetime.ts';

/** 已结束的期次最多留 2 条（与卡池口径一致），进行中/未开始不限 */
const MAX_ENDED = 2;

export interface CurioCollectResult {
  candidates: CurioCandidate[];
  stats: CurioSourceStats;
  warnings: string[];
}

/** 抓所有登记信源；单个源失败不影响其它源 */
export async function collectCurios(ctx: SourceContext, sources: CurioSource[]): Promise<CurioCollectResult> {
  const candidates: CurioCandidate[] = [];
  const stats: CurioSourceStats = [];
  const warnings: string[] = [];
  for (const source of sources) {
    try {
      const got = await source.collect(ctx);
      candidates.push(...got);
      stats.push({ id: source.id, candidates: got.length, ok: true });
      ctx.log('[curios] ' + source.id + ' (' + source.tier + ') 候选 ' + got.length + ' 条');
      if (!got.length) warnings.push('[curios] ' + source.id + ' 未解析到「当季奇物」（接口字段可能变更）');
    } catch (e: any) {
      stats.push({ id: source.id, candidates: 0, ok: false, error: e?.message ?? String(e) });
      warnings.push('[curios] ' + source.id + ' 抓取失败: ' + (e?.message ?? String(e)));
      ctx.log('[curios] ' + source.id + ' 抓取失败:', e?.message ?? e);
    }
  }
  return { candidates, stats, warnings };
}

function statusOf(startMs: number | null, endMs: number | null, now: number): CurioEntry['status'] {
  if (startMs !== null && endMs !== null) return now < startMs ? '未开始' : now > endMs ? '已结束' : '进行中';
  if (startMs === null && endMs !== null) return now > endMs ? '已结束' : '进行中';
  if (startMs !== null && endMs === null) return now < startMs ? '未开始' : '进行中';
  return '时间待定';
}

function rank(status: CurioEntry['status']): number {
  if (status === '进行中') return 0;
  if (status === '未开始') return 1;
  return 2;
}

/** 同名同期候选去重（多源合并时，时间更完整的那条优先） */
function dedupe(list: CurioCandidate[]): CurioCandidate[] {
  const byKey = new Map<string, CurioCandidate>();
  for (const c of list) {
    const key = c.game_key + '|' + c.pool_name.trim();
    const prev = byKey.get(key);
    if (!prev) { byKey.set(key, c); continue; }
    const prevScore = (prev.start_at ? 1 : 0) + (prev.end_at ? 1 : 0);
    const nextScore = (c.start_at ? 1 : 0) + (c.end_at ? 1 : 0);
    if (nextScore > prevScore) byKey.set(key, c);
  }
  return [...byKey.values()];
}

function mergeSources(a: SourceRef[], b: SourceRef[]): SourceRef[] {
  const out: SourceRef[] = [];
  const seen = new Set<string>();
  for (const ref of [...a, ...b]) {
    const key = ref.id + '|' + (ref.url ?? '');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(ref);
  }
  return out;
}

export interface ApplyCuriosResult {
  feed: any;
  warnings: string[];
  entries: number;
}

/**
 * 写回 feed：只处理「有登记信源」的游戏。
 * - 该游戏所有信源都失败 → 保留既有 seasonal_curios，写告警；
 * - 有信源成功但候选为空 → 置 []（官方确实没有在售奇物）+ 告警；
 * - 其余按 进行中 → 未开始 → 已结束（最多 2 条）排序后写入。
 */
export function applyCuriosToFeed(
  feed: any,
  candidates: CurioCandidate[],
  opts: { now?: number; sources?: CurioSource[]; stats?: CurioSourceStats },
): ApplyCuriosResult {
  const now = typeof opts.now === 'number' && Number.isFinite(opts.now) ? opts.now : Date.now();
  const warnings: string[] = [];
  const games = feed?.data?.games;
  if (!Array.isArray(games)) return { feed, warnings: ['[curios] feed 中没有 games 数组，跳过当季奇物写入'], entries: 0 };

  const covered = new Set<string>((opts.sources ?? []).flatMap((s) => s.games));
  const okSources = new Set((opts.stats ?? []).filter((s) => s.ok).map((s) => s.id));
  const allFailed = okSources.size === 0;
  const byGame = new Map<string, CurioCandidate[]>();
  for (const c of dedupe(candidates)) {
    const list = byGame.get(c.game_key);
    if (list) list.push(c);
    else byGame.set(c.game_key, [c]);
  }

  let entries = 0;
  const nextGames = games.map((game: any) => {
    const key = String(game?.key ?? '');
    if (!covered.has(key)) return game;
    const list = byGame.get(key) ?? [];
    if (!list.length) {
      if (allFailed) {
        warnings.push('[curios] ' + key + ' 所有信源均不可用，保留既有 seasonal_curios');
        return game;
      }
      warnings.push('[curios] ' + key + ' 未解析到当季奇物，seasonal_curios 置空');
      return { ...game, seasonal_curios: [] };
    }

    const resolved: CurioEntry[] = list.map((c) => {
      const startMs = c.start_at ? Date.parse(c.start_at) : null;
      const endMs = c.end_at ? Date.parse(c.end_at) : null;
      const status = statusOf(startMs, endMs, now);
      const daysRemaining = status === '进行中' && endMs !== null ? Math.max(0, cstDayDiff(now, endMs)) : null;
      return {
        id: c.source.id + ':' + c.pool_name,
        pool_name: c.pool_name,
        kind: c.kind,
        // 官方措辞优先（kind_name / channel_name），缺失时回落到枚举标签
        kind_label: c.kind_name || CURIO_KIND_LABEL[c.kind],
        channel: c.channel,
        channel_label: c.channel_name || CURIO_CHANNEL_LABEL[c.channel],
        items: [...c.items],
        version: c.version,
        start_at: c.start_at,
        end_at: c.end_at,
        status,
        days_remaining: daysRemaining,
        confidence: c.source.tier === 'L0' ? 'high' : 'low',
        sources: mergeSources([], [c.source]),
        evidence: c.evidence,
        note: c.note,
      };
    });

    resolved.sort((a, b) => {
      const r = rank(a.status) - rank(b.status);
      if (r !== 0) return r;
      if (a.status === '进行中') {
        return (Date.parse(a.end_at ?? '') || Number.POSITIVE_INFINITY) - (Date.parse(b.end_at ?? '') || Number.POSITIVE_INFINITY);
      }
      return (Date.parse(a.start_at ?? '') || 0) - (Date.parse(b.start_at ?? '') || 0);
    });
    const visible = resolved.filter((e, i) => e.status !== '已结束' || resolved.filter((x) => x.status === '已结束').indexOf(e) < MAX_ENDED);
    entries += visible.length;
    return { ...game, seasonal_curios: visible };
  });

  const nextFeed = { ...feed, data: { ...feed.data, games: nextGames } };
  return { feed: nextFeed, warnings, entries };
}

/** 便于日志/health：一行概述当期奇物 */
export function describeCurios(entries: CurioEntry[]): string {
  const ongoing = entries.filter((e) => e.status === '进行中');
  return ongoing.length ? ongoing.map((e) => e.pool_name).join('、') : '（无进行中）';
}

/** 供测试/调用方构造 ISO（保持与 feed 里其它时间字段同形） */
export function curioIso(iso: string | null): string | null {
  return iso ? toCstIso(Date.parse(iso)) : null;
}
