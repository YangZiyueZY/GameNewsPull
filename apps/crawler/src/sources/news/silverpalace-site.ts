// 白银之城官网公告 / 资讯 / 活动（乐元素官网接口）→ feed.news 的外部资讯源。
//
// 入口与卡池适配器（sources/silverpalace/site.ts）同一个：/server/index.php/home/news_list
//   · 列表：https://www.silverpalace.cn/server/index.php/home/news_list?lang=zh-cn&type=announcements|news|events&page=1&size=10
//     （实测 size 上限 10，type 三个分区各自分页）
//   · 详情：https://www.silverpalace.cn/zh-cn/newsDetail?id=<id>
// 抓取用 withSourceCache 落盘 data/source-cache/silverpalace-site-news.json（离线只读缓存）。
import { fetchJson, withSourceCache } from '../http.ts';
import { GAMES } from '../../../config/games.ts';
import { toCstIso } from '../../utils/datetime.ts';
import type { NewsItem } from '../../extract/normalize.ts';
import type { SourceContext } from '../../pools/types.ts';
import type { ExternalNewsSource } from './types.ts';

export const SP_SITE_ORIGIN = 'https://www.silverpalace.cn';
export const SP_NEWS_API = SP_SITE_ORIGIN + '/server/index.php/home/news_list';
export const SP_NEWS_CACHE_ID = 'silverpalace-site-news';
export const SP_GAME_KEY = 'silverpalace';
/** 官网三个分区；顺序只影响同一时间条目的稳定顺序 */
export const SP_NEWS_TYPES = ['announcements', 'news', 'events'] as const;
const PAGE_SIZE = 10;
const MAX_PAGES = 3;

export interface SpNewsRow {
  id: string | number;
  title?: string;
  desc?: string;
  cover?: string;
  banner_img?: string;
  category?: string;
  /** 官方发布时间（秒级时间戳） */
  show_time?: number | string;
  /** 东八区日期 "2026-12-14"（show_time 缺失时回退） */
  publish_date?: string;
}

function validUrl(url: any): string {
  const s = String(url ?? '').trim();
  return /^https?:\/\//.test(s) ? s : '';
}

/** 秒级时间戳 → 东八区 ISO；非法值返回 null */
export function spShowTimeIso(value: unknown): string | null {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  const ms = n * 1000;
  if (ms < Date.UTC(2020, 0, 1) || ms > Date.UTC(2040, 0, 1)) return null;
  return toCstIso(ms);
}

/** 列表行 → NewsItem（纯函数）。缺标题/缺可解析时间的行跳过，不猜。 */
export function parseSilverpalaceNews(rows: SpNewsRow[]): NewsItem[] {
  const game = GAMES.find(g => g.key === SP_GAME_KEY);
  if (!game) return [];
  const out: NewsItem[] = [];
  const seen = new Set<string>();
  for (const row of rows ?? []) {
    const id = String(row?.id ?? '').trim();
    const title = String(row?.title ?? '').trim();
    if (!id || !title || seen.has(id)) continue;
    seen.add(id);
    let at = spShowTimeIso(row?.show_time);
    if (!at) {
      // publish_date 只保证是 "YYYY-MM-DD" 形状，还要校验它是真实存在的日期（2026-12-40 不进位）
      const day = String(row?.publish_date ?? '').trim();
      const m = day.match(/^(\d{4})-(\d{2})-(\d{2})$/);
      if (m) {
        const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
        const daysInMonth = new Date(Date.UTC(y, mo, 0)).getUTCDate();
        if (mo >= 1 && mo <= 12 && d >= 1 && d <= daysInMonth) at = day + 'T00:00:00+08:00';
      }
    }
    if (!at) continue;
    const images = Array.from(new Set([validUrl(row?.cover), validUrl(row?.banner_img)].filter(Boolean)));
    const desc = String(row?.desc ?? '').trim();
    out.push({
      id: 'sp-site:' + id,
      game_key: game.key,
      game_name: game.name,
      type: 'dynamic',
      title,
      summary: desc === title ? '' : desc,
      published_at: at,
      url: SP_SITE_ORIGIN + '/zh-cn/newsDetail?id=' + encodeURIComponent(id),
      cover: images[0],
      images,
      source_mid: game.mid,
      source_name: '白银之城官网',
    });
  }
  return out;
}

const FETCH_ATTEMPTS = 3;

/** 单页抓取（3 次重试）：云端 runner 偶发 fetch failed，不应让单个分区/单页拖垮整份官网资讯 */
async function fetchPage(type: string, page: number): Promise<SpNewsRow[]> {
  const url = SP_NEWS_API + '?lang=zh-cn&type=' + type + '&page=' + page + '&size=' + PAGE_SIZE;
  let lastErr: unknown = null;
  for (let attempt = 1; attempt <= FETCH_ATTEMPTS; attempt++) {
    try {
      const res = await fetchJson<any>(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, timeoutMs: 20_000 });
      if (Number(res?.code ?? 0) !== 0) throw new Error('接口返回 code=' + String(res?.code));
      return Array.isArray(res?.data?.list) ? res.data.list : [];
    } catch (e) {
      lastErr = e;
      if (attempt < FETCH_ATTEMPTS) await new Promise(r => setTimeout(r, 1000 * attempt));
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

async function fetchAllRows(): Promise<SpNewsRow[]> {
  const rows: SpNewsRow[] = [];
  const seen = new Set<string>();
  let okTypes = 0;
  for (const type of SP_NEWS_TYPES) {
    let typeOk = true;
    for (let page = 1; page <= MAX_PAGES; page++) {
      let list: SpNewsRow[];
      try {
        list = await fetchPage(type, page);
      } catch (e: any) {
        if (page === 1) typeOk = false;
        console.warn('[news] silverpalace-site-news ' + type + ' 第 ' + page + ' 页抓取失败（' + (page === 1 ? '跳过该分区' : '保留已取到的页') + '）:', e?.message ?? e);
        break;
      }
      for (const row of list) {
        const key = String(row?.id ?? '');
        if (key && seen.has(key)) continue;
        if (key) seen.add(key);
        rows.push({ ...row, category: row?.category ?? type });
      }
      if (list.length < PAGE_SIZE) break;
    }
    if (typeOk) okTypes++;
  }
  // 三个分区全挂 = 整体失败（交给 withSourceCache 走缓存/记失败）；部分分区成功则保留已取到的条目
  if (okTypes === 0) throw new Error('白银之城官网资讯三个分区全部抓取失败');
  return rows;
}

export const silverpalaceSiteNewsSource: ExternalNewsSource = {
  id: SP_NEWS_CACHE_ID,
  game_key: SP_GAME_KEY,
  label: '白银之城官网',
  async collect(ctx: SourceContext): Promise<NewsItem[]> {
    const rows = await withSourceCache(ctx, SP_NEWS_CACHE_ID, fetchAllRows);
    if (!rows) throw new Error('白银之城官网资讯抓取失败且无离线缓存');
    return parseSilverpalaceNews(rows);
  },
};
