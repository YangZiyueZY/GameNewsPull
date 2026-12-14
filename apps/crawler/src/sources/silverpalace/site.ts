// 白银之城（乐元素）官网公告适配器（id: silverpalace-site，tier L0，games: ['silverpalace']）。
//
// 数据源（2026-12-14 公测首日实测）——官网是 Nuxt 3 SSR + island，前端把接口 base 藏在运行时配置里：
//   · bundle _nuxt/todYHkdy.js 里 p2（→ 导出别名 aa）:
//       p2 = () => { const t = String(nt().public.apiBase || '');
//                    return /^https?:\/\//.test(t) ? t.replace(/\/+$/, '')
//                         : ''.concat(window.location.origin).concat(t).replace(/\/+$/, ''); }
//   · apiBase 由 SSR 注入：window.__NUXT__.config.public.apiBase = "/server/index.php"
//   （海外站 silverpalace.elementagames.com 同样是 "/server/index.php"，只是 oversea:true）
//   ⇒ 真实入口是 https://www.silverpalace.cn/server/index.php/home/...（此前试的 /home/news_list 直接 404 就是漏了这一段）。
//   列表 https://www.silverpalace.cn/server/index.php/home/news_list?lang=zh-cn&type=events&page=1&size=10
//   正文 https://www.silverpalace.cn/server/index.php/home/news_detail?id=33
//   备用域名 silverpalace.leyuansu.com（canonical）同一套接口，可原样替换主机名。
//
// 站内没有独立的「概率公示」路由或接口：__nuxt/builds/meta/<buildId>.json 的 prerendered 只有 20 条静态路由
// （/home /news /newsDetail /game_rules /roles /world …，无 probability/gacha/rate），
// /server/index.php/home/{probability,gacha_probability,rate} 一律 PHP 404，i18n 里的 gacha 段是「个人破幕记录」页。
// 概率一手数据落在活动公告正文：【概率提升角色／动机】+【破幕说明】里的「基础概率/综合概率（含保底）/至多 N 次破幕」，
// 公告末尾还写着「完整概率请前往游戏内破幕界面『查看详情』查阅」——官网口径只到这里，适配器不替官方补全。
//
// 解析口径（对照 2026-12-14 的两篇真实公告）：
//   标题「X」限时剧目开场 → 角色池（limited_character），UP = 正文「限定5星角色「X」」；
//   标题「X」限时独白开场 → 动机池（动机不是角色，chars 为空，类型记 other：本站不展示无 UP 角色的池）。
//   时间：只解析「开放时间」行里的「A ~ B」。A 为「服务器开放后」（= 开服瞬间，公告里没有绝对时刻）→ start_at=null，
//         绝不拿 config 的公测时间回填；B 走年月日+时分秒（支持 2027年1月4日 / 2027/2/17 / 2027-01-04 三种写法）。
//   概率：base/combo/pity 三个数只在原文出现时才有值，缺一律 null（parseSpPoolFacts 是纯函数，便于离线回归）。
import { fetchJson, stripHtml, withSourceCache } from '../http.ts';
import type { PoolCandidate, PoolType, SourceAdapter, SourceContext } from '../../pools/types.ts';
import { cstParts, fromCstParts, toCstIso } from '../../utils/datetime.ts';

/** 官网主机（canonical 域名 silverpalace.leyuansu.com 同样可直接替换） */
export const SP_ORIGIN = 'https://www.silverpalace.cn';
/** SSR 注入的 window.__NUXT__.config.public.apiBase（见文件头 p2 反解） */
export const SP_API_BASE = SP_ORIGIN + '/server/index.php';
export const SP_PAGE = SP_ORIGIN + '/zh-cn/home';
const ID = 'silverpalace-site';
/** 列表接口的 size 上限就是 10（传 50/200 也只回 10 条，实测） */
const LIST_PAGE_SIZE = 10;
/** 只需要活动（events）分区里的卡池公告；最多翻 3 页（当前 8 条 = 1 页） */
const MAX_LIST_PAGES = 3;
/** 单次采集最多展开的公告数 */
const MAX_ARTICLES = 8;
const EVIDENCE_MAX = 200;

/** 公告列表接口的原始条（只声明用到的字段） */
export interface SpListItem {
  id: string;
  title: string;
  category: string;
  desc: string;
  cover: string | null;
  /** 官方发布时间（秒级时间戳） */
  show_time: number | null;
  publish_date: string;
}

/** 列表快照：接口是分页的，把用到的页原样存下来（离线测试/缓存都吃这一份） */
export interface SpListCache {
  url: string;
  pages: any[];
}

/** 卡池公告里与「概率公示」有关的字段（全部允许 null：原文没写就不猜） */
export interface SpPoolFacts {
  /** 基础概率（%），如 0.4 */
  base_rate: number | null;
  /** 综合概率（含保底，%），如 1.4 / 1.5 */
  combo_rate: number | null;
  /** 「至多 N 次破幕，必定获得至少 1 个」里的 N */
  pity_pulls: number | null;
  /** 破幕消耗的道具（角色池=审视弹，动机池=解谜弹） */
  currency: string | null;
  /** 正文点名的限定 5 星（角色或动机） */
  five_star: string | null;
  /** 概率同步提升的 4 星名单 */
  four_star: string[];
  /** 是否写明「保底计数跨期继承」 */
  share_pity: boolean;
  /** 「开放时间」原文（人读证据） */
  open_text: string | null;
}

/** 卡池公告标题：「X」限时剧目开场 / 「X」限时独白开场 / 「X」限时剧目复刻开场（复刻沿用同款句式） */
const POOL_TITLE_RE = /[「『]([^」』]{1,30})[」』][^「』]{0,12}(剧目|独白)[^「』]{0,12}开场/;

/** 列表接口单页 → 条目（纯函数，供离线测试） */
export function parseSpNewsListPayload(payload: any): SpListItem[] {
  const list = payload?.data?.list ?? payload?.list;
  if (!Array.isArray(list)) return [];
  const out: SpListItem[] = [];
  const seen = new Set<string>();
  for (const raw of list) {
    const id = raw?.id == null ? '' : String(raw.id).trim();
    const title = String(raw?.title ?? '').trim();
    if (!id || !title || seen.has(id)) continue;
    seen.add(id);
    const showTime = Number(raw?.show_time);
    out.push({
      id,
      title,
      category: String(raw?.category ?? '').trim(),
      desc: String(raw?.desc ?? '').trim(),
      cover: raw?.cover ? String(raw.cover) : null,
      show_time: Number.isFinite(showTime) ? showTime : null,
      publish_date: String(raw?.publish_date ?? '').trim(),
    });
  }
  return out;
}

/** 多页 → 条目（按 id 去重，新的在前：show_time 相同再按 id 数字倒序） */
export function parseSpNewsList(pages: any[]): SpListItem[] {
  const seen = new Set<string>();
  const out: SpListItem[] = [];
  for (const page of pages ?? []) {
    for (const item of parseSpNewsListPayload(page)) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      out.push(item);
    }
  }
  return out.sort((a, b) => {
    const diff = (b.show_time ?? 0) - (a.show_time ?? 0);
    return diff !== 0 ? diff : Number(b.id) - Number(a.id);
  });
}

/** 东八区钟面字段 → ISO（越界如 2 月 30 日返回 null，绝不让 Date 静默进位） */
function isoFromParts(y: number, mo: number, d: number, h: number, mi: number, s: number): string | null {
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h < 0 || h > 23 || mi < 0 || mi > 59 || s < 0 || s > 59) return null;
  const ms = fromCstParts(y, mo, d, h, mi) + s * 1000;
  const p = cstParts(ms);
  if (p.year !== y || p.month !== mo || p.day !== d || p.hour !== h || p.minute !== mi || p.second !== s) return null;
  return toCstIso(ms);
}

/** 「2027年1月4日 11:59:59」/「2027/2/17 3:59:59」/「2027-01-04 11:59:59」→ 东八区 ISO */
export function parseSpDateTime(raw: string): string | null {
  const text = String(raw ?? '');
  const m = text.match(/(\d{4})\s*[年\/\-.]\s*(\d{1,2})\s*[月\/\-.]\s*(\d{1,2})\s*日?\s*(\d{1,2})\s*[:：]\s*(\d{2})(?:\s*[:：]\s*(\d{2}))?/);
  if (!m) return null;
  return isoFromParts(+m[1], +m[2], +m[3], +m[4], +m[5], m[6] ? +m[6] : 0);
}

/** 相对起点（没有绝对时刻）的写法：一律 start_at = null，绝不回填公测时间 */
const RELATIVE_START_RE = /(服务器开放后|开服后|版本更新后|维护结束后|服务器开启后)/;

/** 从「开放时间」行解析起止（原文证据一并返回） */
export function parseSpOpenRange(text: string): { start_at: string | null; end_at: string | null; raw: string | null } {
  const lines = String(text ?? '').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!/(开放时间|活动时间|开启时间)/.test(line)) continue;
    // 区间可能同一行（◇【开放时间】◆ A ~ B），也可能在下面几行：stripHtml 会把「</h1> / </p>」
    // 各换一次行，真实公告里「◇【开放时间】」与「◆ A ~ B」之间还夹着空行，所以要跳过空行往后找。
    const candidates = [line.replace(/^.*?(开放时间|活动时间|开启时间)[】\]：:\s]*/, '')];
    for (let j = i + 1; j <= Math.min(lines.length - 1, i + 3); j++) {
      if (lines[j] && lines[j].trim()) candidates.push(lines[j]);
      if (candidates.length >= 3) break;
    }
    for (const candidate of candidates) {
      const cleaned = String(candidate)
        .replace(/[◆◇✦▍\s]+/g, ' ')
        .replace(/[（(]\s*(服务器时间|UTC\+?8|東八区|东八区)\s*[）)]/gi, ' ')
        .trim();
      const m = cleaned.match(/^(.*?)\s*[~～]\s*(.*)$/);
      if (!m) continue;
      const left = m[1].trim();
      const right = m[2].trim();
      if (!left || !right) continue;
      const end = parseSpDateTime(right);
      if (!end) continue;
      const start = RELATIVE_START_RE.test(left) ? null : parseSpDateTime(left);
      return { start_at: start, end_at: end, raw: left + ' ~ ' + right };
    }
  }
  return { start_at: null, end_at: null, raw: null };
}

/** 纯解析：公告正文 → 概率/保底/消耗/4 星名单（离线可测） */
export function parseSpPoolFacts(text: string): SpPoolFacts {
  // 允许直接吃正文 HTML（fetch 回来的 content 就是 HTML）：入口统一去标签，纯文本入参同样安全
  const plain = stripHtml(String(text ?? ''));
  const num = (re: RegExp): number | null => {
    const m = plain.match(re);
    if (!m) return null;
    const value = Number(m[1]);
    return Number.isFinite(value) ? value : null;
  };
  const fiveStar = plain.match(/限定\s*5\s*星(?:角色|动机)\s*[「『]([^」』]{1,30})[」』]/);
  const fourStar: string[] = [];
  const fourBlock = plain.match(/4\s*星(?:角色|动机)((?:\s*[「『][^」』]{1,30}[」』])+)/);
  if (fourBlock) {
    for (const m of fourBlock[1].matchAll(/[「『]([^」』]{1,30})[」』]/g)) fourStar.push(m[1].trim());
  }
  const currency = plain.match(/[「『](审视弹|解谜弹)[」』]/);
  const range = parseSpOpenRange(plain);
  return {
    base_rate: num(/基础概率(?:为)?\s*([\d.]+)\s*%/),
    combo_rate: num(/综合概率(?:（含保底）|\(含保底\))?(?:为)?\s*([\d.]+)\s*%/),
    pity_pulls: num(/至多\s*(\d+)\s*次破幕/),
    currency: currency ? currency[1] : null,
    five_star: fiveStar ? fiveStar[1].trim() : null,
    four_star: fourStar,
    share_pity: /保底计数[^。\n]{0,20}继承/.test(plain),
    open_text: range.raw,
  };
}

/** 标题 → 池名/池类型/是否复刻（剧目=角色池，独白=动机池） */
export function parseSpPoolTitle(title: string): { name: string; kind: '剧目' | '独白'; rerun: boolean } | null {
  const m = String(title ?? '').match(POOL_TITLE_RE);
  if (!m) return null;
  const name = m[1].trim();
  if (!name || name.indexOf('开场') >= 0) return null;
  return { name, kind: m[2] === '独白' ? '独白' : '剧目', rerun: /复刻|返场/.test(m[0]) };
}

/** 池类型归一：剧目=限定角色池（复刻→复刻池）；独白=动机池（动机非角色，本站口径记 other） */
function poolTypeOf(kind: '剧目' | '独白', rerun: boolean): PoolType {
  if (kind === '独白') return 'other';
  return rerun ? 'rerun_character' : 'limited_character';
}

/** 纯解析：列表条目 + 正文接口 → 卡池候选（离线可测） */
export function parseSpPoolArticle(
  item: SpListItem,
  detail: any,
  fetchedAt?: string,
  gameKey = 'silverpalace',
): PoolCandidate[] {
  const body = detail?.data ?? detail;
  const title = String(body?.title ?? item.title ?? '').trim();
  const head = parseSpPoolTitle(title);
  if (!head) return [];
  const html = String(body?.content ?? '');
  if (!html.trim()) return [];

  const text = stripHtml(html);
  const facts = parseSpPoolFacts(text);
  const range = parseSpOpenRange(text);
  const poolType = poolTypeOf(head.kind, head.rerun);
  const isCharacter = poolType === 'limited_character' || poolType === 'rerun_character';
  const showTime = Number(body?.show_time ?? item.show_time);
  const publishedAt = Number.isFinite(showTime)
    ? toCstIso(showTime * 1000)
    : (item.publish_date ? item.publish_date + 'T00:00:00+08:00' : null);
  const version = (text.match(/(\d+\.\d+)\s*版本/) ?? [])[1] ?? null;

  const notes: string[] = [];
  notes.push(isCharacter
    ? '限定5星角色「' + (facts.five_star ?? '未点名') + '」概率提升'
    : '动机池（官方称「动机」，池名句式「限时独白」）：动机不是角色，chars 为空');
  if (facts.base_rate !== null || facts.combo_rate !== null) {
    notes.push('官方概率：基础 ' + (facts.base_rate === null ? '未写' : facts.base_rate + '%')
      + ' / 综合（含保底）' + (facts.combo_rate === null ? '未写' : facts.combo_rate + '%'));
  } else {
    notes.push('公告未给出基础/综合概率（官网只写「完整概率请前往游戏内破幕界面查看」）');
  }
  if (facts.pity_pulls !== null) notes.push('保底：至多 ' + facts.pity_pulls + ' 次破幕必定获得当期限定5星');
  if (facts.currency) notes.push('破幕消耗「' + facts.currency + '」');
  if (facts.four_star.length) notes.push('4★概率提升：' + facts.four_star.join('、'));
  if (facts.share_pity) notes.push('保底计数跨期继承（与其他类型卡池分别计算）');
  if (range.raw && range.start_at === null) notes.push('起点原文「' + range.raw.split('~')[0].trim() + '」无绝对锚点，start_at=null');
  if (!range.raw) notes.push('正文未给出「开放时间」区间');

  const evidenceParts = [title];
  if (facts.base_rate !== null || facts.combo_rate !== null || facts.pity_pulls !== null) {
    evidenceParts.push('基础 ' + (facts.base_rate ?? '?') + '% / 综合 ' + (facts.combo_rate ?? '?') + '% / 至多 '
      + (facts.pity_pulls ?? '?') + ' 次破幕');
  }
  if (facts.open_text) evidenceParts.push(facts.open_text);

  return [{
    game_key: gameKey,
    pool_name: head.name,
    pool_type: poolType,
    characters: isCharacter && facts.five_star ? [facts.five_star] : [],
    start_at: range.start_at,
    end_at: range.end_at,
    version,
    period: null,
    published_at: publishedAt,
    evidence: evidenceParts.join('｜').slice(0, EVIDENCE_MAX),
    note: notes.join('；'),
    source: { id: ID, tier: 'L0', url: spDetailUrl(item.id), fetched_at: fetchedAt ?? null },
  }];
}

/** 列表接口 URL（size 上限 10；type=events 只取活动分区） */
export function spListUrl(page = 1, lang = 'zh-cn'): string {
  return SP_API_BASE + '/home/news_list?lang=' + lang + '&type=events&page=' + page + '&size=' + LIST_PAGE_SIZE;
}

/** 正文接口 URL（news_detail 是公开的；news_preview 需要签名，返回 code=-403，故不用） */
export function spDetailUrl(id: string, lang = 'zh-cn'): string {
  return SP_API_BASE + '/home/news_detail?id=' + encodeURIComponent(String(id)) + (lang ? '&lang=' + lang : '');
}

/** 采集：活动列表 → 逐篇正文 → 卡池候选 */
export async function collectSilverpalaceSite(ctx: SourceContext): Promise<PoolCandidate[]> {
  const cache = await withSourceCache<SpListCache>(ctx, ID + '-list', async () => {
    const pages: any[] = [];
    for (let page = 1; page <= MAX_LIST_PAGES; page++) {
      const payload = await fetchJson<any>(spListUrl(page), { timeoutMs: 20_000 });
      pages.push(payload?.data ?? payload);
      const totalPage = Number(pages[pages.length - 1]?.total_page ?? 1);
      if (!Number.isFinite(totalPage) || page >= totalPage) break;
    }
    return { url: spListUrl(1), pages };
  });
  if (!cache) {
    ctx.log('[source:' + ID + '] 公告列表不可用（离线无缓存或请求失败），返回空');
    return [];
  }

  const items = parseSpNewsList(cache.pages);
  const picked = items.filter((item) => POOL_TITLE_RE.test(item.title)).slice(0, MAX_ARTICLES);
  const out: PoolCandidate[] = [];
  const seen = new Set<string>();
  for (const item of picked) {
    const detail = await withSourceCache<any>(ctx, ID + '-article-' + item.id, () =>
      fetchJson<any>(spDetailUrl(item.id), { timeoutMs: 20_000 }),
    );
    if (!detail) {
      ctx.log('[source:' + ID + '] 公告正文 ' + item.id + ' 不可用（离线且无缓存或请求失败），跳过');
      continue;
    }
    for (const candidate of parseSpPoolArticle(item, detail, ctx.nowCst)) {
      const key = candidate.pool_type + '|' + candidate.pool_name + '|' + (candidate.start_at ?? '');
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(candidate);
    }
  }
  if (!out.length) ctx.log('[source:' + ID + '] 未解析出任何卡池');
  return out;
}

export const silverpalaceSiteAdapter: SourceAdapter = {
  id: ID,
  tier: 'L0',
  label: '白银之城官网公告',
  games: ['silverpalace'],
  collect: collectSilverpalaceSite,
};

export default silverpalaceSiteAdapter;
