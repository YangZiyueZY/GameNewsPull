// 星布谷地官网公告/资讯（米哈游 CMS）→ feed.news 的外部资讯源。
//
// 入口与交叉验证登记（config/crosscheck.ts 的 planet-cms）同源：
//   https://act-api-takumi-static.mihoyo.com/content_v2_user/app/26702175a73c4f67/getContentList?iChanId=1262&iPage=1&iPageSize=30&sLangKey=zh-cn
// iChanId 1262 = 全站；返回顺序非严格时间序（实测首条是 8 月的概率公示），发布时间取 dtStartTime（见 parsePlanetNews 注释）。
// 抓取用 withSourceCache 落盘 data/source-cache/planet-cms-news.json（离线重建只读缓存，不联网）。
import { fetchJson, withSourceCache } from '../http.ts';
import { GAMES } from '../../../config/games.ts';
import { cstParts, fromCstParts, toCstIso } from '../../utils/datetime.ts';
import type { NewsItem } from '../../extract/normalize.ts';
import type { SourceContext } from '../../pools/types.ts';
import type { ExternalNewsSource } from './types.ts';

export const PLANET_SITE = 'https://planet.mihoyo.com';
export const PLANET_CMS_APP = '26702175a73c4f67';
export const PLANET_CMS_API = 'https://act-api-takumi-static.mihoyo.com/content_v2_user/app/' + PLANET_CMS_APP + '/getContentList';
const LIST_QUERY = 'iChanId=1262&iPageSize=30&sLangKey=zh-cn';
/** 实测全站 67 条（3 页足够）；页数上限防止接口异常时无限翻页 */
const MAX_PAGES = 3;
export const PLANET_NEWS_CACHE_ID = 'planet-cms-news';
export const PLANET_GAME_KEY = 'petitplanet';

export interface PlanetCmsRow {
  iInfoId: number | string;
  sTitle?: string;
  sIntro?: string;
  sExt?: string;
  dtCreateTime?: string;
  dtStartTime?: string;
}

/** 东八区钟面文本（"2026-12-03 18:21:31"）→ ISO +08:00；非法日期返回 null（不进位） */
export function cstTextToIso(text: string | null | undefined): string | null {
  const m = String(text ?? '').match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]), h = Number(m[4]), mi = Number(m[5]), s = Number(m[6] ?? 0);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) return null;
  const daysInMonth = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  if (d > daysInMonth) return null;
  const ms = fromCstParts(y, mo, d, h, mi);
  if (!ms || Number.isNaN(ms)) return null;
  const p = cstParts(ms + s * 1000);
  if (p.year !== y || p.month !== mo || p.day !== d || p.hour !== h || p.minute !== mi) return null;
  return toCstIso(ms + s * 1000);
}

/** sExt 是 JSON 字符串：{"is_gacha":"","image":[{"name":"...","url":"https://..."}]} */
export function planetCmsImages(sExt: string | undefined): string[] {
  if (!sExt) return [];
  try {
    const ext = JSON.parse(sExt);
    const list = Array.isArray(ext?.image) ? ext.image : [];
    const urls = list.map((img: any) => String(img?.url ?? '').trim()).filter((u: string) => /^https?:\/\//.test(u));
    return Array.from(new Set(urls));
  } catch { return []; }
}

/**
 * CMS 行 → NewsItem（纯函数）。缺标题或缺可解析时间的行跳过，不猜。
 * 时间口径：优先 dtStartTime（官网展示/上线时刻），它才和 B 站官号的发布时间对齐——
 * 实测「公测PV」create 12-02 21:26 / start 12-04 09:00，B 站 12-04 09:00:01；
 * 「预下载开启」create 11-30 17:27 / start 12-01 12:30，B 站 12-01 12:30。
 * 用 create 会把同一件事显示成相差两天的两条。start 缺失/非法/晚于当前时间时回退 dtCreateTime。
 */
export function parsePlanetNews(rows: PlanetCmsRow[], nowMs: number = Date.now()): NewsItem[] {
  const game = GAMES.find(g => g.key === PLANET_GAME_KEY);
  if (!game) return [];
  const out: NewsItem[] = [];
  for (const row of rows ?? []) {
    const title = String(row?.sTitle ?? '').trim();
    if (!title) continue;
    const startIso = cstTextToIso(row?.dtStartTime);
    const createIso = cstTextToIso(row?.dtCreateTime);
    const startOk = !!startIso && new Date(startIso).getTime() <= nowMs + 3_600_000;
    const at = (startOk ? startIso : createIso ?? startIso);
    if (!at) continue;
    const id = String(row?.iInfoId ?? '').trim();
    if (!id) continue;
    const images = planetCmsImages(row?.sExt);
    const intro = String(row?.sIntro ?? '').trim();
    out.push({
      id: 'planet-cms:' + id,
      game_key: game.key,
      game_name: game.name,
      type: 'dynamic',
      title,
      summary: intro === title ? '' : intro,
      published_at: at,
      url: PLANET_SITE + '/news?tab=0&detail=' + encodeURIComponent(id),
      cover: images[0],
      images,
      source_mid: game.mid,
      source_name: '星布谷地官网',
    });
  }
  return out;
}

const FETCH_ATTEMPTS = 3;

/** 单页抓取（3 次重试）：GitHub Actions runner 到米哈游静态 CMS 偶发 fetch failed，单次失败不应让整份官网资讯归零 */
async function fetchPage(page: number): Promise<PlanetCmsRow[]> {
  const url = PLANET_CMS_API + '?' + LIST_QUERY + '&iPage=' + page;
  let lastErr: unknown = null;
  for (let attempt = 1; attempt <= FETCH_ATTEMPTS; attempt++) {
    try {
      const res = await fetchJson<any>(url, { headers: { Referer: PLANET_SITE + '/' }, timeoutMs: 20_000 });
      return Array.isArray(res?.data?.list) ? res.data.list : [];
    } catch (e) {
      lastErr = e;
      if (attempt < FETCH_ATTEMPTS) await new Promise(r => setTimeout(r, 1000 * attempt));
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

async function fetchAllRows(): Promise<PlanetCmsRow[]> {
  const rows: PlanetCmsRow[] = [];
  const seen = new Set<string>();
  for (let page = 1; page <= MAX_PAGES; page++) {
    let list: PlanetCmsRow[];
    try {
      list = await fetchPage(page);
    } catch (e: any) {
      // 首页失败 = 整体失败（交给 withSourceCache 走缓存/记失败）；后续页失败保留已取到的页，不把整份丢光
      if (page === 1) throw e;
      console.warn('[news] planet-cms-news 第 ' + page + ' 页抓取失败，保留前 ' + (page - 1) + ' 页:', e?.message ?? e);
      break;
    }
    for (const row of list) {
      const key = String(row?.iInfoId ?? '');
      if (key && seen.has(key)) continue;
      if (key) seen.add(key);
      rows.push(row);
    }
    if (list.length < 30) break;
  }
  return rows;
}

export const planetCmsNewsSource: ExternalNewsSource = {
  id: PLANET_NEWS_CACHE_ID,
  game_key: PLANET_GAME_KEY,
  label: '星布谷地官网',
  async collect(ctx: SourceContext): Promise<NewsItem[]> {
    const rows = await withSourceCache(ctx, PLANET_NEWS_CACHE_ID, fetchAllRows);
    // 抓取失败且无缓存时 withSourceCache 返回 null：必须显式报错（不再伪装成「0 条」的 ok），
    // 否则 health.news_sources 会显示 ok=true / candidates=0，云端静默丢官网资讯却看不出来。
    if (!rows) throw new Error('星布谷地官网资讯抓取失败（3 次重试后）且无离线缓存');
    return parsePlanetNews(rows);
  },
};
