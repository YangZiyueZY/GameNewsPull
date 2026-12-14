// 外部资讯与 B 站动态的合并 / 去重（纯函数，便于离线回归）。
//
// 口径：同一游戏、同一东八区日历日内，标题（去掉话题标签/emoji/标点/空白后）
//   · 完全相同 → 视为同一条；
//   · 一方包含另一方且短标题长度 ≥ 6、长度比 ≥ 0.6 → 视为同一条（如官网「版本日历」 vs 官号「《白银之城》版本日历」）。
// 冲突时**保留 B 站动态**（带视频/图片/互动信息），外部源那条记为 dropped 并写进日志。
import type { NewsItem } from '../../extract/normalize.ts';
import { cstDayKey } from '../../utils/datetime.ts';
import { GAMES } from '../../../config/games.ts';

/**
 * 标题归一化：去掉 #话题# 标签、游戏名/别名、emoji、标点与全部空白，只留可比较的文字。
 * 去掉游戏名是为了对齐「官网写短标题、官号在标题前加书名号与游戏名」的常见写法：
 *   官网「版本日历」 vs 官号「《白银之城》版本日历」→ 归一化后都是「版本日历」。
 */
export function normalizeNewsTitle(title: string, gameNames: string[] = []): string {
  let s = String(title || '')
    .replace(/#[^#\n]{1,30}#/g, '')
    .replace(/[\p{P}\p{S}\p{Emoji_Presentation}\u200b-\u200d\ufe0f\s]/gu, '');
  for (const name of gameNames.slice().sort((a, b) => b.length - a.length)) {
    if (!name) continue;
    s = s.split(name).join('');
  }
  return s.toLowerCase();
}

/** 某游戏 key 的名字 + 别名（用于标题归一化时去掉游戏名） */
export function gameNameTokens(gameKey: string): string[] {
  const game = GAMES.find(g => g.key === gameKey);
  return game ? [game.name, ...(game.aliases || [])].filter(Boolean) : [];
}

export interface DroppedNews {
  id: string;
  title: string;
  game_key: string;
  reason: string;
  /** 与之重复的已有条目 id */
  duplicate_of: string;
}

export interface MergeNewsResult {
  items: NewsItem[];
  added: NewsItem[];
  dropped: DroppedNews[];
}

interface Fingerprint {
  id: string;
  key: string;
}

function sameStory(a: Fingerprint, b: Fingerprint): string | null {
  if (!a.key || !b.key) return null;
  if (a.key === b.key) return 'same-title';
  const shorter = a.key.length <= b.key.length ? a.key : b.key;
  const longer = a.key.length <= b.key.length ? b.key : a.key;
  if (shorter.length >= 6 && shorter.length / longer.length >= 0.6 && longer.includes(shorter)) return 'title-contained';
  return null;
}

/** 官网与官号对同一件事的发文时间可能差几天（官号预告 / 官网开服当天才发），按标题兜底去重的窗口 */
export const CROSS_DAY_TITLE_WINDOW_DAYS = 7;

/** 摘要相似度（中文 2-gram Jaccard，忽略话题/标点/空白），用于识别「同一篇内容发了两次」 */
export function summarySimilarity(a: string, b: string): number {
  const clean = (s: string): string => String(s || '')
    .replace(/#[^#\n]{1,30}#/g, '')
    .replace(/[\p{P}\p{S}\p{Emoji_Presentation}\u200b-\u200d\ufe0f\s]/gu, '');
  const grams = (s: string): Set<string> => {
    const t = clean(s);
    const set = new Set<string>();
    for (let i = 0; i + 1 < t.length; i++) set.add(t.slice(i, i + 2));
    return set;
  };
  const A = grams(a), B = grams(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const g of A) if (B.has(g)) inter++;
  return inter / (A.size + B.size - inter);
}

/**
 * 近重复去重（B 站内部也要）：同游戏 + 同类型 + 归一化同标题 + 时间相差 ≤ 10 分钟 + 摘要 Jaccard ≥ 0.45。
 * 官方号偶尔把同一篇公告发两次（一次带话题/一次不带，实测白银之城「预下载开启」相隔 1 分 48 秒，
 * Jaccard 0.49；而「异环」视频+动态虽然标题相同、相隔 1 分钟，Jaccard 只有 0.35 且类型不同，必须保留）。
 * 只靠标题+同日会误杀「同一天两条不同内容的公告」，所以再加摘要相似度把关。
 */
export function dedupeNearDuplicateNews(
  items: NewsItem[],
  windowMs: number = 10 * 60_000,
  minSimilarity: number = 0.45,
): { items: NewsItem[]; dropped: DroppedNews[] } {
  const sorted = items.slice().sort((a, b) => new Date(a.published_at).getTime() - new Date(b.published_at).getTime());
  const kept: NewsItem[] = [];
  const dropped: DroppedNews[] = [];
  for (const item of sorted) {
    const ms = new Date(item.published_at).getTime();
    const key = normalizeNewsTitle(item.title, gameNameTokens(item.game_key));
    const prev = key ? kept.find((k) => k.game_key === item.game_key
      && k.type === item.type
      && normalizeNewsTitle(k.title, gameNameTokens(k.game_key)) === key
      && Math.abs(new Date(k.published_at).getTime() - ms) <= windowMs) : undefined;
    if (prev && summarySimilarity(prev.summary, item.summary) >= minSimilarity) {
      dropped.push({ id: item.id, title: item.title, game_key: item.game_key, reason: 'near-duplicate-10min', duplicate_of: prev.id });
      continue;
    }
    kept.push(item);
  }
  return { items: kept, dropped };
}

/**
 * 把外部资讯合并进 B 站动态。返回新数组（不改入参），并给出新增与丢弃明细。
 * 去重口径：
 *   ① 同游戏 + 同东八区日历日：标题归一化后相同，或短标题（≥6 字、长度比 ≥0.6）被长标题包含；
 *   ② 跨天但相差 ≤ 7 天：归一化标题完全相同（官网「她心、炉芯」限时独白开场 12-14 vs 官号预告 12-12）。
 *      只用于「外部 vs 已有（B 站 / 先前外部）」，不对 B 站内部做跨天去重——
 *      官号的连载栏目（四格漫画、每日日历）常年同标题，不能被误杀。
 * 冲突时保留 B 站动态（带视频/图片/互动），外部源那条记 dropped。
 */
export function mergeExternalNews(base: NewsItem[], extra: NewsItem[]): MergeNewsResult {
  // 先清掉 B 站自身的近重复（同一篇公告发了两次），后面的外部去重才不会被重复项干扰
  const baseDeduped = dedupeNearDuplicateNews(base);
  const items = baseDeduped.items.slice();
  const added: NewsItem[] = [];
  const dropped: DroppedNews[] = baseDeduped.dropped.slice();
  // 同日指纹池：按「游戏 + 东八区日历日」分组，避免跨天同名（如上下两期「版本日历」）被误杀
  const pool = new Map<string, Fingerprint[]>();
  // 跨天精确标题索引：只用于外部条目与已有条目比对（键 = 游戏|归一化标题）
  const exactIndex = new Map<string, Array<{ id: string; ms: number }>>();
  const dayMs = (iso: string): number => new Date(String(iso).slice(0, 10) + 'T00:00:00+08:00').getTime();
  const keyOf = (item: NewsItem): string => item.game_key + '|' + normalizeNewsTitle(item.title, gameNameTokens(item.game_key));
  const indexOf = (item: NewsItem) => {
    const k = keyOf(item);
    if (!k.endsWith('|')) {
      const list = exactIndex.get(k) ?? [];
      list.push({ id: item.id, ms: dayMs(item.published_at) });
      exactIndex.set(k, list);
    }
  };
  const push = (item: NewsItem) => {
    const bucket = item.game_key + '|' + cstDayKey(item.published_at);
    const list = pool.get(bucket) ?? [];
    list.push({ id: item.id, key: normalizeNewsTitle(item.title, gameNameTokens(item.game_key)) });
    pool.set(bucket, list);
    indexOf(item);
  };
  for (const item of items) push(item);

  const windowMs = CROSS_DAY_TITLE_WINDOW_DAYS * 86_400_000;
  for (const item of extra.slice().sort((a, b) => new Date(a.published_at).getTime() - new Date(b.published_at).getTime())) {
    const bucket = item.game_key + '|' + cstDayKey(item.published_at);
    const list = pool.get(bucket) ?? [];
    const fp: Fingerprint = { id: item.id, key: normalizeNewsTitle(item.title, gameNameTokens(item.game_key)) };
    let reason: string | null = null;
    let duplicateOf = '';
    for (const other of list) {
      const hit = sameStory(fp, other);
      if (hit) { reason = hit; duplicateOf = other.id; break; }
    }
    if (!reason && fp.key) {
      const ms = dayMs(item.published_at);
      for (const other of exactIndex.get(keyOf(item)) ?? []) {
        if (Math.abs(other.ms - ms) <= windowMs) { reason = 'same-title-nearby-day'; duplicateOf = other.id; break; }
      }
    }
    if (reason) {
      dropped.push({ id: item.id, title: item.title, game_key: item.game_key, reason, duplicate_of: duplicateOf });
      continue;
    }
    items.push(item);
    added.push(item);
    list.push(fp);
    pool.set(bucket, list);
    indexOf(item);
  }
  return { items, added, dropped };
}
