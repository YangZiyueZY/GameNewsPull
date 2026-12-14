// 交叉验证信源的纯解析器：原始响应 → 事实主张（release / next_version / rating）+ 条目列表。
// 约定：不联网、不读文件、不抛错（解析不了就返回 ok:false + error），便于离线单测。
import type { CrosscheckSource } from '../../../config/crosscheck.ts';
import type { ParsedSource, EvidenceClaim, SourceItem } from '../../extract/verify.ts';
import { cstIso, cstDay, extractDayClaims, resolveDay, RELEASE_KEYS } from '../../extract/verify.ts';

function stripTags(html: string): string {
  return String(html ?? '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

function failed(source: CrosscheckSource, error: string): ParsedSource {
  return { source_id: source.id, ok: false, error, items: [], claims: [] };
}

function sortedItems(items: SourceItem[]): SourceItem[] {
  return items.slice().sort((a, b) => String(b.at ?? '').localeCompare(String(a.at ?? '')));
}

/** 米哈游官网 CMS：data.list[]；dtCreateTime 是「YYYY-MM-DD HH:mm:ss」东八区无时区串 */
export function parseMihoyoCms(payload: any, source: CrosscheckSource, nowIso: string): ParsedSource {
  const list = payload?.data?.list;
  if (!Array.isArray(list)) return failed(source, 'data.list 缺失（retcode=' + String(payload?.retcode) + '）');
  const items: SourceItem[] = [];
  const claims: EvidenceClaim[] = [];
  for (const row of list) {
    const title = String(row?.sTitle ?? '').trim();
    if (!title) continue;
    const at = cstIso(row?.dtCreateTime ?? row?.dtStartTime ?? null);
    const url = 'https://planet.mihoyo.com/news?tab=0&detail=' + String(row?.iInfoId ?? '');
    items.push({ id: String(row?.iInfoId ?? title), title, at, url });
    // 只认标题里带「上线 / 公测 / 定档 / 开服 / 发售」的档期句，避免把「（9 月 20 日更新）」当上线日
    if (!RELEASE_KEYS.test(title)) continue;
    for (const c of extractDayClaims(title, at ?? nowIso)) {
      claims.push({ field: 'release', value: c.day, raw: title, at, url });
    }
  }
  return { source_id: source.id, ok: true, error: null, items: sortedItems(items), claims };
}

/** 服务端渲染的 meta：取 <title> 与 og:description（海外官网 SPA 唯一稳定可取的字段） */
export function parseHtmlMeta(html: string, source: CrosscheckSource, nowIso: string): ParsedSource {
  const text = String(html ?? '');
  const title = stripTags((text.match(/<title>([\s\S]*?)<\/title>/i) ?? [])[1] ?? '');
  const ogTitle = stripTags((text.match(/og:title"\s+content="([^"]*)"/i) ?? [])[1] ?? '');
  const ogDesc = stripTags((text.match(/og:description"\s+content="([^"]*)"/i) ?? [])[1] ?? '');
  const headline = ogTitle || title;
  if (!headline && !ogDesc) return failed(source, '页面没有 <title>/og:description');
  const items: SourceItem[] = (title || headline)
    ? [{ id: source.id + ':headline', title: title || headline, at: cstIso(nowIso), url: source.page }]
    : [];
  const claims: EvidenceClaim[] = [];
  // 三个字段一起看：<title> 常常才是「X.Y 版本 + 开启日期」的那句（og:title 只写公测口号）
  const allText = [title, ogTitle, ogDesc].filter(Boolean).join(' | ');

  // 「1.0全新版本「沐雪季：冬日得闲时」12月11日正式开启」
  const versionRe = /(\d+\.\d+)\s*(?:全新)?版本\s*[「『]([^」』]+)[」』]\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/;
  const vm = versionRe.exec(allText);
  if (vm) {
    const day = resolveDay(Number(vm[3]), Number(vm[4]), nowIso);
    if (day) {
      claims.push({
        field: 'next_version',
        value: vm[1] + ' 版本「' + vm[2] + '」',
        raw: allText,
        at: day + 'T00:00:00+08:00',
        url: source.page,
      });
    }
  }

  // raw 取命中档期句的上下文（extractDayClaims 已裁 ±10/14 字）：官网 og:description 常只是游戏简介，
  // 拿它当「定档 12 月 14 日」的证据原文会让人看不出日期从哪来（白银之城国服页即如此）。
  for (const c of extractDayClaims(allText, nowIso)) {
    claims.push({ field: 'release', value: c.day, raw: c.raw || headline, at: cstIso(nowIso), url: source.page });
  }
  return { source_id: source.id, ok: true, error: null, items, claims };
}

/** iTunes lookup：results[0] 才是本作；resultCount=0 表示未上架（地区/包名不符） */
export function parseItunes(payload: any, source: CrosscheckSource, nowIso: string): ParsedSource {
  const row = payload?.results?.[0];
  if (!row) return failed(source, 'resultCount=' + String(payload?.resultCount ?? 0) + '（未上架或地区不符）');
  const url = String(row.trackViewUrl ?? source.page);
  const items: SourceItem[] = [{
    id: String(row.trackId ?? row.bundleId ?? source.id),
    title: String(row.trackName ?? ''),
    at: cstIso(row.currentVersionReleaseDate ?? row.releaseDate ?? null),
    url,
  }];
  const claims: EvidenceClaim[] = [];
  const releaseDay = cstDay(row.releaseDate);
  if (releaseDay) {
    claims.push({
      field: 'release', value: releaseDay, raw: 'App Store releaseDate=' + String(row.releaseDate),
      at: cstIso(row.releaseDate), url, toleranceDays: 14,
    });
  }
  if (row.averageUserRating) {
    claims.push({
      field: 'rating', value: Number(row.averageUserRating).toFixed(2) + ' / ' + String(row.userRatingCount ?? 0) + ' 条',
      raw: 'version ' + String(row.version ?? '') + '，bundle ' + String(row.bundleId ?? ''),
      at: cstIso(nowIso), url,
    });
  }
  return { source_id: source.id, ok: true, error: null, items, claims };
}

/** MediaWiki action=query：最近改动列表（社区结构化源，只用于「有没有更晚的更新」） */
export function parseMediawikiRecent(payload: any, source: CrosscheckSource): ParsedSource {
  const list = payload?.query?.recentchanges;
  if (!Array.isArray(list)) return failed(source, 'query.recentchanges 缺失');
  const items: SourceItem[] = list.map((row: any) => ({
    id: String(row?.revid ?? row?.title ?? ''),
    title: String(row?.title ?? ''),
    at: cstIso(row?.timestamp ?? null),
    url: source.page + encodeURIComponent(String(row?.title ?? '')),
  }));
  return { source_id: source.id, ok: true, error: null, items: sortedItems(items), claims: [] };
}

/** 列表页 HTML：链接 URL 里带 YYYYMM 的新闻/图鉴条目（游民星空这类服务端渲染专区页） */
export function parseHtmlList(html: string, source: CrosscheckSource, nowIso: string): ParsedSource {
  const text = String(html ?? '');
  const seen = new Set<string>();
  const items: SourceItem[] = [];
  const claims: EvidenceClaim[] = [];
  const re = /<a[^>]*href="([^"]+)"[^>]*>([\s\S]{0,200}?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const href = m[1];
    const title = stripTags(m[2]);
    if (!title || title.length < 4) continue;
    const dm = /\/\d{4}(\d{2})\//.exec(href) || /\/(\d{4})(\d{2})\//.exec(href);
    if (!dm) continue;
    const url = href.startsWith('http') ? href : (href.startsWith('//') ? 'https:' + href : new URL(href, source.page).href);
    if (seen.has(url)) continue;
    seen.add(url);
    const month = Number(dm[1]);
    const year = Number(dm[0].replace(/\//g, '').slice(0, 4));
    const at = year >= 2000 && month >= 1 && month <= 12 ? year + '-' + (month < 10 ? '0' + month : String(month)) + '-01T00:00:00+08:00' : null;
    items.push({ id: url, title, at, url });
    if (RELEASE_KEYS.test(title)) {
      for (const c of extractDayClaims(title, at ?? nowIso)) {
        claims.push({ field: 'release', value: c.day, raw: title, at, url });
      }
    }
  }
  if (!items.length) return failed(source, '列表页没有解析出条目（选择器/正则需更新）');
  return { source_id: source.id, ok: true, error: null, items: sortedItems(items), claims };
}

/** RSS 2.0：<item><title><link><pubDate>，全站 feed 需按游戏名/别名过滤 */
export function parseRss(xml: string, source: CrosscheckSource, aliases: string[]): ParsedSource {
  const text = String(xml ?? '');
  const blocks = [...text.matchAll(/<item>([\s\S]*?)<\/item>/gi)].map((x) => x[1]);
  if (!blocks.length) return failed(source, '没有 <item> 节点');
  const pick = (block: string, tag: string): string => {
    const m = new RegExp('<' + tag + '>([\\s\\S]*?)<\\/' + tag + '>', 'i').exec(block);
    return m ? stripTags(m[1]) : '';
  };
  const items: SourceItem[] = [];
  for (const block of blocks) {
    const title = pick(block, 'title');
    const link = pick(block, 'link');
    const pub = pick(block, 'pubDate');
    if (!title || !link) continue;
    const at = cstIso(pub ? new Date(pub).toISOString() : null);
    items.push({ id: link, title, at, url: link });
  }
  const matched = aliases.length
    ? items.filter((i) => aliases.some((a) => a && i.title.includes(a)))
    : items;
  return { source_id: source.id, ok: true, error: null, items: sortedItems(matched), claims: [] };
}

/** 按登记的 kind 分派；payload 对 JSON 类源是已解析对象，对 HTML/XML 类是字符串 */
export function parseByKind(
  source: CrosscheckSource,
  payload: any,
  nowIso: string,
  aliases: string[] = [],
): ParsedSource {
  switch (source.kind) {
    case 'mihoyo-cms': return parseMihoyoCms(payload, source, nowIso);
    case 'html-meta': return parseHtmlMeta(String(payload), source, nowIso);
    case 'itunes-lookup': return parseItunes(payload, source, nowIso);
    case 'mediawiki-recent': return parseMediawikiRecent(payload, source);
    case 'html-list': return parseHtmlList(String(payload), source, nowIso);
    case 'rss-feed': return parseRss(String(payload), source, aliases);
    default: return failed(source, '未知信源类型: ' + String((source as any).kind));
  }
}
