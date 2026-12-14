// 外部资讯源注册表（官网公告/资讯列表 → feed.news）。
// 与卡池信源（sources/registry.ts）、外观奖池信源（curios/registry.ts）并列但独立：
// 这些源只补「资讯」，不参与卡池裁决；库里没有的官网公告靠它们补齐（B 站官号不是每篇都转）。
import type { NewsItem } from '../../extract/normalize.ts';
import type { SourceContext } from '../../pools/types.ts';
import type { ExternalNewsSource } from './types.ts';
import { planetCmsNewsSource } from './planet-cms.ts';
import { silverpalaceSiteNewsSource } from './silverpalace-site.ts';

export const NEWS_SOURCES: ExternalNewsSource[] = [
  planetCmsNewsSource,        // 星布谷地官网（米哈游 CMS，iChanId=1262 全站）
  silverpalaceSiteNewsSource, // 白银之城官网（announcements / news / events 三分区）
];

/** 只收最近 N 天的官网资讯：与 B 站动态的抓取窗口（index.ts MAX_AGE_DAYS=45）对齐，避免把测试期旧公告灌进来 */
export const NEWS_LOOKBACK_DAYS = 45;

export interface CollectNewsResult {
  items: NewsItem[];
  stats: Array<{ id: string; candidates: number; ok: boolean; error?: string }>;
}

export async function collectExternalNews(
  ctx: SourceContext,
  sources: ExternalNewsSource[] = NEWS_SOURCES,
  lookbackDays: number = NEWS_LOOKBACK_DAYS,
): Promise<CollectNewsResult> {
  const items: NewsItem[] = [];
  const stats: CollectNewsResult['stats'] = [];
  const cutoff = ctx.now - lookbackDays * 86_400_000;
  for (const source of sources) {
    try {
      const list = await source.collect(ctx);
      const recent = list.filter((it) => {
        const ms = new Date(it.published_at).getTime();
        return Number.isFinite(ms) && ms >= cutoff;
      });
      items.push(...recent);
      stats.push({ id: source.id, candidates: recent.length, ok: true });
      ctx.log('[news] ' + source.id + ' 官网资讯 ' + recent.length + ' 条（窗口 ' + lookbackDays + ' 天，原始 ' + list.length + ' 条）');
    } catch (e: any) {
      stats.push({ id: source.id, candidates: 0, ok: false, error: e?.message ?? String(e) });
      ctx.log('[news] ' + source.id + ' 抓取失败（不影响其它源）:', e?.message ?? e);
    }
  }
  return { items, stats };
}

export { mergeExternalNews, normalizeNewsTitle } from './merge.ts';
export type { ExternalNewsSource } from './types.ts';
export type { DroppedNews, MergeNewsResult } from './merge.ts';
export { planetCmsNewsSource, parsePlanetNews, cstTextToIso, planetCmsImages, PLANET_NEWS_CACHE_ID } from './planet-cms.ts';
export { silverpalaceSiteNewsSource, parseSilverpalaceNews, spShowTimeIso, SP_NEWS_CACHE_ID } from './silverpalace-site.ts';
