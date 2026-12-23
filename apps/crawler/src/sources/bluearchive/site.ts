// 蔚蓝档案（国服官网）招募预告适配器（id: bluearchive-site，tier L0，games: ['bluearchive']）。
//
// 数据源：https://bluearchive-cn.com/api/news/list?pageIndex=1&pageNum=30&type=1
//   type=1 全部 / 2 公告 / 3 资讯 / 4 活动（实测每篇预告都带标准招募句式）
// 为什么需要它：12-17 的 4 个限时招募，B 站官号只在 12-11 一条长文里列了池名（没给「招募时间」也没写成员），
//   旧的 bluearchive B 站解析器要求「招募时间 X月X日 … ~ X月X日 HH:MM」+「3★…成员“X”」，
//   于是 12-17 之后 up_banners 只剩已结束的旧池、current_up_characters 为空。
//   官网每篇【预告】都写全了：「限时限定招募【正义的伙伴啊，我追随着你】即将开启！…全新3★限定成员“玲纱（魔法）”…
//   ■ 招募时间 12月17日 维护结束后 ~ 12月31日 13:59」，直接复用 bili/pools.ts 的 parseBlueArchiveText 即可。
import { fetchJson, stripHtml, withSourceCache } from '../http.ts';
import { toCstIso } from '../../utils/datetime.ts';
import { parseBlueArchiveText } from '../bili/pools.ts';
import type { PoolCandidate, SourceAdapter, SourceContext } from '../../pools/types.ts';

const SITE = 'https://bluearchive-cn.com';
const CACHE_ID = 'bluearchive-site-news';
const LIST_URL = SITE + '/api/news/list?pageIndex=1&pageNum=30&type=1';

export interface BaSiteRow {
  id: number | string;
  title?: string;
  content?: string;
  /** 毫秒时间戳 */
  publishTime?: number | string;
  type?: number | string;
}

/** 官网正文的 HTML 实体（&ldquo; 等）→ 字符，再交给 stripHtml 去标签 */
export function decodeBaEntities(html: string): string {
  return String(html ?? '')
    .replace(/&(?:ldquo|#8220|#34|quot);/gi, '"')
    .replace(/&(?:rdquo|#8221);/gi, '"')
    .replace(/&(?:lsquo|#8216|#39|apos);/gi, "'")
    .replace(/&(?:rsquo|#8217);/gi, "'")
    .replace(/&(?:nbsp|#160);/gi, ' ')
    .replace(/&(?:bull|middot);/gi, '·')
    .replace(/&(?:ndash|#8211);/gi, '-')
    .replace(/&(?:mdash|#8212);/gi, '—')
    .replace(/&(?:hellip);/gi, '…');
}

/** 官网公告行 → 卡池候选（纯函数）。只处理带「招募」的正文；解析不出时间/池名的由 parseBlueArchiveText 自行返回 []。 */
export function parseBaSiteNews(rows: BaSiteRow[]): PoolCandidate[] {
  const out: PoolCandidate[] = [];
  const seen = new Set<string>();
  for (const row of rows ?? []) {
    const id = String(row?.id ?? '').trim();
    if (!id) continue;
    const html = decodeBaEntities(String(row?.content ?? '')).replace(/<br\b[^>]*>/gi, '\n').replace(/<\/p>/gi, '\n');
    const text = stripHtml(html);
    if (!/招募/.test(text)) continue;
    const ts = Number(row?.publishTime);
    const publishedAt = Number.isFinite(ts) && ts > 0 ? toCstIso(ts) : null;
    if (!publishedAt) continue;
    const url = SITE + '/news/' + encodeURIComponent(id);
    const cands = parseBlueArchiveText(text, { id: 'ba-site:' + id, gameKey: 'bluearchive', publishedAt, url });
    for (const c of cands) {
      const key = [c.pool_name, c.start_at, c.end_at, (c.characters || []).join(',')].join('|');
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ ...c, source: { ...c.source, url } });
    }
  }
  return out;
}

async function fetchRows(): Promise<BaSiteRow[]> {
  let lastErr: unknown = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetchJson<any>(LIST_URL, { headers: { 'User-Agent': 'Mozilla/5.0', Referer: SITE + '/' }, timeoutMs: 20_000 });
      if (Number(res?.code ?? 0) !== 0) throw new Error('官网资讯接口 code=' + String(res?.code));
      return Array.isArray(res?.data?.rows) ? res.data.rows : [];
    } catch (e) {
      lastErr = e;
      if (attempt < 3) await new Promise((r) => setTimeout(r, 1000 * attempt));
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

async function collectBlueArchiveSite(ctx: SourceContext): Promise<PoolCandidate[]> {
  const rows = await withSourceCache(ctx, CACHE_ID, fetchRows);
  if (!rows) throw new Error('蔚蓝档案官网招募公告抓取失败且无离线缓存');
  const out = parseBaSiteNews(rows);
  ctx.log('[source:bluearchive-site] 官网招募公告解析出 ' + out.length + ' 个候选');
  return out;
}

export const bluearchiveSiteAdapter: SourceAdapter = {
  id: 'bluearchive-site',
  tier: 'L0',
  label: '蔚蓝档案官网招募预告',
  games: ['bluearchive'],
  collect: collectBlueArchiveSite,
};

export default bluearchiveSiteAdapter;
