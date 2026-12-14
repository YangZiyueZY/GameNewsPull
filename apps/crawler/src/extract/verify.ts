// 交叉验证的「归一化 + 裁决」层：纯函数，离线可测（tests/crosscheck.test.ts）。
// 输入 = feed.json 的单游戏状态 + 各信源解析出的事实主张；输出 = 逐字段的裁决结果。
// 口径（与仓库其它部分一致）：
//   · 解析不到就记 source_missing，绝不猜；
//   · release（上线/定档日）冲突只对登记了 strict 的源生效，其它字段的差异降级为 feed_behind 提示；
//   · feed 的「暂未公布 / 待定档 / 尚未上线」是哨兵值，不是事实，比对时按未知处理。
import type { SourceTier } from './pools/types.ts';
import type { CrosscheckField, CrosscheckSource } from '../config/crosscheck.ts';

const CST_OFFSET_MS = 8 * 3_600_000;

/** feed 里表示「官方没公布」的哨兵值：与信源主张比对时一律按「未知」处理 */
export const FEED_UNKNOWN = new Set(['暂未公布', '待定档', '尚未上线', '版本资讯更新中']);

/** 只有带「档期语气」的句子才算上线日主张；「9 月 20 日更新」这类维护/活动日期不算 */
export const RELEASE_KEYS = /上线|公测|定档|开服|发售/;

export interface EvidenceClaim {
  field: CrosscheckField;
  /** 归一化后的主张值：release='YYYY-MM-DD'；next_version='1.0 版本「沐雪季」'；rating='4.76 / 693' */
  value: string;
  /** 原文（标题 / 字段原文），报告里给出，便于人工复核 */
  raw: string;
  /** 证据时间（东八区 ISO），可为 null */
  at: string | null;
  url: string;
  /** 该主张的容差天数（默认 1，App Store 上架日按 14 天） */
  toleranceDays?: number;
}

export interface SourceItem {
  id: string;
  title: string;
  at: string | null;
  url: string;
}

export interface ParsedSource {
  source_id: string;
  ok: boolean;
  error: string | null;
  items: SourceItem[];
  claims: EvidenceClaim[];
  note?: string;
  /**
   * 该次解析针对哪款游戏（多游戏共享一个源时必须带，如全站 RSS / 垂媒列表）。
   * 缺省时按「源覆盖的所有游戏」归属，兼容早先的单游戏解析调用。
   */
  game_key?: string;
}

export interface ClaimVerdict {
  source_id: string;
  tier: SourceTier | null;
  value: string;
  status: 'agree' | 'conflict' | 'info';
  raw: string;
  url: string;
  at: string | null;
}

export interface FactCheck {
  field: CrosscheckField;
  feed_value: string | null;
  status: 'agree' | 'conflict' | 'feed_behind' | 'unverifiable' | 'source_missing';
  claims: ClaimVerdict[];
  note: string | null;
}

export interface GameCrosscheck {
  key: string;
  game_name: string;
  checks: FactCheck[];
  sources: Array<{ id: string; name: string; tier: SourceTier; ok: boolean; items: number; claims: number; error: string | null }>;
  notes: string[];
  /** 没有 conflict 即为 ok（feed_behind 只是提示：我们慢了，不是我们错了） */
  ok: boolean;
}

export interface CrosscheckReport {
  generated_at: string;
  sources_checked: number;
  games: GameCrosscheck[];
  conflicts: number;
  feed_behind: number;
  ok: boolean;
}

function pad2(n: number): string {
  return n < 10 ? '0' + n : String(n);
}

function isValidDay(day: string): boolean {
  const t = Date.parse(day + 'T00:00:00Z');
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === day;
}

/** 'YYYY-MM-DD HH:mm:ss'（CMS 的无时区串，按东八区解释）/ ISO → 东八区 ISO */
export function cstIso(value?: string | null): string | null {
  if (!value) return null;
  const text = String(value).trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(text);
  if (m) return m[1] + '-' + m[2] + '-' + m[3] + 'T' + m[4] + ':' + m[5] + ':' + (m[6] ?? '00') + '+08:00';
  const t = Date.parse(text);
  if (!Number.isFinite(t)) return null;
  // 去掉毫秒，保持与 feed 里其它时间字段同形（2026-12-03T13:10:00+08:00）
  return new Date(t + CST_OFFSET_MS).toISOString().replace(/\.\d{3}Z$/, '').replace(/Z$/, '') + '+08:00';
}

/** → 东八区日历日 'YYYY-MM-DD' */
export function cstDay(value?: string | null): string | null {
  const iso = cstIso(value);
  return iso ? iso.slice(0, 10) : null;
}

/** b - a 的日历日差（东八区，整数） */
export function dayDiff(aDay: string, bDay: string): number {
  return Math.round((Date.parse(bDay + 'T00:00:00Z') - Date.parse(aDay + 'T00:00:00Z')) / 86_400_000);
}

/** 把「M 月 D 日」补成年份：以参考时刻的东八区年月为准，跨半年视为相邻年份（12 月看到「1 月 5 日」= 次年） */
export function resolveDay(month: number, day: number, refIso: string | null): string | null {
  if (!(month >= 1 && month <= 12) || !(day >= 1 && day <= 31)) return null;
  const refDay = cstDay(refIso) ?? cstDay(new Date().toISOString());
  const refYear = refDay ? Number(refDay.slice(0, 4)) : new Date().getUTCFullYear();
  const refMonth = refDay ? Number(refDay.slice(5, 7)) : 1;
  let year = refYear;
  if (month - refMonth > 6) year -= 1;
  else if (refMonth - month > 6) year += 1;
  const out = year + '-' + pad2(month) + '-' + pad2(day);
  return isValidDay(out) ? out : null;
}

/** 从一段文字里抽「M 月 D 日」档期主张（要求命中档期关键词，避免把维护时间/活动日期当上线日） */
export function extractDayClaims(text: string, refIso: string | null, keys: RegExp = RELEASE_KEYS): Array<{ day: string; raw: string }> {
  const src = String(text ?? '');
  const out: Array<{ day: string; raw: string }> = [];
  const re = /(\d{1,2})\s*月\s*(\d{1,2})\s*日/g;
  const seen = new Set<string>();
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const start = Math.max(0, m.index - 10);
    const end = Math.min(src.length, m.index + m[0].length + 14);
    const ctx = src.slice(start, end);
    if (!keys.test(ctx)) continue;
    // 「测试定档 11 月 7 日开启」是测试档期，不是上线日：除非同一句里写明公测/正式上线，否则丢弃
    if (/测试|体验服|删档|招募|内测/.test(ctx) && !/公测|正式上线/.test(ctx)) continue;
    const day = resolveDay(Number(m[1]), Number(m[2]), refIso);
    if (!day || seen.has(day)) continue;
    seen.add(day);
    out.push({ day, raw: src.slice(start, end).replace(/\s+/g, ' ').trim() });
  }
  return out;
}

function tierOf(sources: CrosscheckSource[], id: string): SourceTier | null {
  const hit = sources.find((s) => s.id === id);
  return hit ? hit.tier : null;
}

/**
 * 逐游戏裁决。feed 是 docs/feed.json 的结构；parsed 是各信源解析结果；
 * sources 是登记表（用于取 tier 与 strict）。
 */
export function buildCrosscheckReport(
  feed: any,
  parsed: ParsedSource[],
  sources: CrosscheckSource[],
  nowIso: string,
): CrosscheckReport {
  const news: any[] = Array.isArray(feed?.news) ? feed.news : [];
  const today = cstDay(nowIso);
  const games: GameCrosscheck[] = [];

  for (const game of feed?.data?.games ?? []) {
    const key = String(game?.key ?? '');
    const gameSources = sources.filter((s) => s.games.includes(key));
    // 没有登记交叉验证信源的游戏不进报告（避免整站 13 款游戏刷屏「无该源数据」）
    if (!gameSources.length) continue;
    const gameParsed = parsed.filter((p) => (p.game_key
      ? p.game_key === key
      : gameSources.some((s) => s.id === p.source_id)));
    // 同一源里重复的同一主张（列表页常出现同一篇稿子的多个入口）只保留第一条
    const claimsOf = (field: CrosscheckField): Array<EvidenceClaim & { source_id: string }> => {
      const seen = new Set<string>();
      const out: Array<EvidenceClaim & { source_id: string }> = [];
      for (const p of gameParsed) {
        for (const c of p.claims) {
          if (c.field !== field) continue;
          const key = p.source_id + '|' + c.value;
          if (seen.has(key)) continue;
          seen.add(key);
          out.push({ ...c, source_id: p.source_id });
        }
      }
      return out;
    };

    const checks: FactCheck[] = [];
    const notes: string[] = [];

    // —— ① 上线 / 定档日 ——
    const releaseFeed = cstDay(game?.release?.date ?? null);
    const releaseClaims = claimsOf('release');
    let releaseStatus: FactCheck['status'];
    if (!releaseFeed) releaseStatus = 'unverifiable';
    else if (!releaseClaims.length) releaseStatus = 'source_missing';
    else releaseStatus = 'conflict';
    // 严格源（官网 / 海外官网）一旦对不上就是冲突：不允许被「14 天容差的 App Store 上架日」掩盖
    const strictIds = new Set(gameSources.filter((s) => s.strict).map((s) => s.id));
    let strictConflict = false;
    const releaseVerdicts: ClaimVerdict[] = releaseClaims.map((c) => {
      const tolerance = c.toleranceDays ?? 1;
      const diff = releaseFeed ? Math.abs(dayDiff(c.value, releaseFeed)) : null;
      const agree = diff !== null && diff <= tolerance;
      if (agree) releaseStatus = 'agree';
      else if (strictIds.has(c.source_id)) strictConflict = true;
      return {
        source_id: c.source_id, tier: tierOf(sources, c.source_id), value: c.value,
        status: agree ? 'agree' : 'conflict', raw: c.raw, url: c.url, at: c.at,
      };
    });
    if (strictConflict) releaseStatus = 'conflict';
    checks.push({
      field: 'release', feed_value: releaseFeed, status: releaseStatus, claims: releaseVerdicts,
      note: strictConflict
        ? '严格源（官网）与 feed 的上线日不一致，需要人工核对'
        : (releaseStatus === 'agree' ? null : (releaseClaims.length ? '各信源主张与 feed 的上线日不一致' : '没有信源给出可解析的档期句')),
    });

    // —— ② 下个版本 ——
    const nextAt = cstDay(game?.next_version_at ?? null);
    const nextLabel = String(game?.next_version ?? '').trim();
    const nextClaims = claimsOf('next_version');
    let nextStatus: FactCheck['status'];
    if (!nextClaims.length) nextStatus = 'source_missing';
    else if (nextAt) nextStatus = 'conflict';
    else if (nextLabel && !FEED_UNKNOWN.has(nextLabel)) nextStatus = 'unverifiable';
    else nextStatus = 'agree';
    const nextVerdicts: ClaimVerdict[] = nextClaims.map((c) => {
      const claimDay = cstDay(c.at);
      let status: ClaimVerdict['status'] = 'info';
      if (nextAt && claimDay) {
        status = claimDay === nextAt ? 'agree' : 'conflict';
        if (status === 'agree') nextStatus = 'agree';
      } else if (nextLabel && !FEED_UNKNOWN.has(nextLabel)) {
        const hit = nextLabel.includes(c.value) || c.value.includes(nextLabel) || (claimDay !== null && nextLabel.includes(claimDay));
        status = hit ? 'agree' : 'info';
        if (hit) nextStatus = 'agree';
      } else if (claimDay && today && claimDay >= today) {
        status = 'info';
        nextStatus = 'feed_behind';
      } else if (claimDay) {
        status = 'agree';
        nextStatus = 'agree';
      }
      return {
        source_id: c.source_id, tier: tierOf(sources, c.source_id), value: c.value,
        status, raw: c.raw, url: c.url, at: c.at,
      };
    });
    checks.push({
      field: 'next_version', feed_value: nextAt ?? (nextLabel || null), status: nextStatus, claims: nextVerdicts,
      note: nextStatus === 'feed_behind'
        ? '官方已公布下个版本档期，feed 仍写「' + nextLabel + '」——需要在 curation/games 配置或动态解析里补上'
        : null,
    });

    // —— ③ 资讯新鲜度（我们是否落后于其它源）——
    const feedLatest = news
      .filter((n) => n?.game_key === key && n?.published_at)
      .map((n) => String(n.published_at))
      .sort()
      .pop() ?? null;
    // 只有「条目时间 = 发布时间」的源才参与新鲜度比较；活跃度类源（wiki 编辑、meta 抓取时刻）只做提示
    const freshnessSources = gameSources.filter((s) => s.news_freshness !== false);
    const sourceLatest = gameParsed
      .filter((p) => freshnessSources.some((s) => s.id === p.source_id))
      .map((p) => ({ id: p.source_id, latest: p.items.map((i) => i.at).filter((x): x is string => !!x).sort().pop() ?? null }))
      .filter((x) => !!x.latest);
    const newer = sourceLatest.filter((x) => !feedLatest || String(x.latest) > feedLatest);
    const newsStatus: FactCheck['status'] = !sourceLatest.length ? 'source_missing' : (newer.length ? 'feed_behind' : 'agree');
    for (const p of gameParsed) {
      if (freshnessSources.some((s) => s.id === p.source_id)) continue;
      const latest = p.items.map((i) => i.at).filter((x): x is string => !!x).sort().pop() ?? null;
      if (latest) {
        const src = sources.find((s) => s.id === p.source_id);
        notes.push((src?.name ?? p.source_id) + ' 最近活动时间 ' + latest.replace('T', ' ').slice(0, 16) + '（活跃度参考，不计入新鲜度）');
      }
    }
    checks.push({
      field: 'news',
      feed_value: feedLatest,
      status: newsStatus,
      claims: sourceLatest.map((x) => ({
        source_id: x.id, tier: tierOf(sources, x.id), value: String(x.latest), status: newer.some((n) => n.id === x.id) ? 'info' : 'agree',
        raw: '该源最新条目时间', url: (sources.find((s) => s.id === x.id)?.page) ?? '', at: x.latest,
      })),
      note: newer.length ? '这些源存在比 feed 更晚的条目（B 站官号可能未同步/我们抓取窗口未覆盖）' : null,
    });

    // —— ④ 仅信息类事实（评分等），不参与冲突判定 ——
    for (const c of claimsOf('rating')) {
      notes.push((sources.find((s) => s.id === c.source_id)?.name ?? c.source_id) + '：' + c.value + '（' + c.raw + '）');
    }

    games.push({
      key, game_name: String(game?.game_name ?? key), checks, notes,
      sources: gameSources.map((s) => {
        const p = gameParsed.find((x) => x.source_id === s.id);
        return { id: s.id, name: s.name, tier: s.tier, ok: !!p?.ok, items: p?.items.length ?? 0, claims: p?.claims.length ?? 0, error: p?.error ?? (p ? null : '未抓取') };
      }),
      ok: !checks.some((c) => c.status === 'conflict'),
    });
  }

  const conflicts = games.reduce((n, g) => n + g.checks.filter((c) => c.status === 'conflict').length, 0);
  const feedBehind = games.reduce((n, g) => n + g.checks.filter((c) => c.status === 'feed_behind').length, 0);
  return {
    generated_at: nowIso,
    sources_checked: sources.length,
    games,
    conflicts,
    feed_behind: feedBehind,
    ok: conflicts === 0,
  };
}
