// 多信源交叉验证配置：把「除 B 站官号之外」的权威信源登记在这里，
// 由 scripts/crosscheck.ts（npm run verify:facts）抓取并与 feed 逐字段比对。
//
// 登记原则（与 plans/multi-source-banner-contract.md 的信源分级一致）：
//   L0 = 厂商一手（官网 CMS / 海外官网），L1 = 官方分发渠道（App Store），
//   L2 = 社区结构化（bwiki），L3 = 二手垂媒（游民星空 / 游研社）。
// 只登记「无需登录、无需签名、无 cookie」的入口；微博 / 好游快爆 / 萌娘百科 / B 站游戏中心
// 实测要登录或被 WAF 拦截，只作人工参考，不进本表。
import type { SourceTier } from '../src/pools/types.ts';

/** 信源类型 → 用哪个纯解析器（apps/crawler/src/sources/crosscheck/parsers.ts） */
export type CrosscheckKind = 'mihoyo-cms' | 'html-meta' | 'itunes-lookup' | 'mediawiki-recent' | 'html-list' | 'rss-feed';

/** 可核验的事实：上线/定档日、下个版本、资讯新鲜度、评分（仅信息） */
export type CrosscheckField = 'release' | 'next_version' | 'news' | 'rating';

export interface CrosscheckSource {
  id: string;
  name: string;
  tier: SourceTier;
  kind: CrosscheckKind;
  /** 机器可读入口：脚本真正抓的 URL（无签名 / 无登录 / 无 cookie） */
  api: string;
  /** 人读入口：报告里作为证据链接给出 */
  page: string;
  /** 覆盖的 game key（与 config/games.ts 的 key 对应） */
  games: string[];
  verifies: CrosscheckField[];
  /** 必须带的请求头（米哈游 CMS 会看 Referer） */
  headers?: Record<string, string>;
  /** 离线复现用的裁剪快照（相对 data/fixtures/，由 scripts/crosscheck.ts --offline 读取） */
  fixture: string;
  /** 严格源：与 feed 冲突时 verify:facts --strict 退出码 1 */
  strict?: boolean;
  /**
   * 该源的条目时间能否与「资讯发布时间」直接比较（默认 true）。
   * false 用于：html-meta 只能取到抓取时刻、MediaWiki recentchanges 是编辑时刻——
   * 它们是「活跃度」证据，不是「发了新公告」的证据，混进新鲜度比较会误报 feed_behind。
   */
  news_freshness?: boolean;
  note?: string;
}

export const CROSSCHECK_SOURCES: CrosscheckSource[] = [
  {
    id: 'planet-cms',
    name: '星布谷地官网公告（米哈游 CMS）',
    tier: 'L0',
    kind: 'mihoyo-cms',
    // 官网前端自身调用的 CMS 接口（从 planet.mihoyo.com 的 _nuxt bundle 反解出的 app id）
    api: 'https://act-api-takumi-static.mihoyo.com/content_v2_user/app/26702175a73c4f67/getContentList?iChanId=1262&iPage=1&iPageSize=30&sLangKey=zh-cn',
    page: 'https://planet.mihoyo.com/news',
    games: ['petitplanet'],
    verifies: ['release', 'news'],
    headers: { Referer: 'https://planet.mihoyo.com/' },
    fixture: 'sources/planet-cms.json',
    strict: true,
    note: 'iChanId：1262=全部 / 1264=公告 / 1265=资讯 / 1263=活动（实测 iTotal=64）。返回顺序非严格时间序，需按 dtCreateTime 自行排序；去重键 iInfoId。',
  },
  {
    id: 'planet-hoyo',
    name: 'HoYoverse 全球官网（服务端渲染 meta）',
    tier: 'L0',
    kind: 'html-meta',
    api: 'https://planet.hoyoverse.com/zh-cn/',
    page: 'https://planet.hoyoverse.com/zh-cn/',
    games: ['petitplanet'],
    verifies: ['release', 'next_version'],
    news_freshness: false,
    fixture: 'sources/planet-hoyo.html',
    strict: true,
    note: '海外站是 SPA，但 <title>/og:description 由服务端渲染，可稳定取「X.Y 版本 + 开启日期」与公测口径。',
  },
  {
    id: 'appstore-cn',
    name: 'App Store 国区（米哈游发行主体）',
    tier: 'L1',
    kind: 'itunes-lookup',
    api: 'https://itunes.apple.com/lookup?id=6776623426&country=cn',
    page: 'https://apps.apple.com/cn/app/id6776623426',
    games: ['petitplanet'],
    verifies: ['release', 'rating'],
    fixture: 'sources/itunes-petitplanet.json',
    note: 'releaseDate 是「上架/预下载开放日」，通常早于公测日（本例 2026-11-30 vs 12-04），比对按 14 天容差；sellerName 可核验发行主体。',
  },
  {
    id: 'bwiki-xbgd',
    name: 'bwiki 星布谷地 WIKI（B 站官方 WIKI 平台）',
    tier: 'L2',
    kind: 'mediawiki-recent',
    api: 'https://wiki.biligame.com/xbgd/api.php?action=query&list=recentchanges&rclimit=20&rcnamespace=0&format=json',
    page: 'https://wiki.biligame.com/xbgd/',
    games: ['petitplanet'],
    verifies: ['news'],
    news_freshness: false,
    fixture: 'sources/bwiki-xbgd-recent.json',
    note: '只有 /xbgd/api.php 可用；/planet/api.php、index.php?action=raw、Special:RecentChanges?feed=rss 都被 301 回全站壳。',
  },
  {
    id: 'gamersky-xbgd',
    name: '游民星空《星布谷地》专区',
    tier: 'L3',
    kind: 'html-list',
    api: 'https://www.gamersky.com/z/xbgd/',
    page: 'https://www.gamersky.com/z/xbgd/',
    games: ['petitplanet'],
    verifies: ['release', 'news'],
    fixture: 'sources/gamersky-xbgd.html',
    note: '服务端渲染 HTML，链接 URL 含 YYYYMM 可做时间锚；/rss/ 返回 403，只能解析列表页。',
  },
  {
    id: 'yystv-rss',
    name: '游研社 RSS（编辑制垂媒）',
    tier: 'L3',
    kind: 'rss-feed',
    api: 'https://www.yystv.cn/rss/feed',
    page: 'https://www.yystv.cn/',
    games: ['petitplanet', 'silverpalace'],
    verifies: ['news'],
    fixture: 'sources/yystv-rss.xml',
    note: '全站 RSS（非按游戏），条目需按游戏名/别名过滤；只用于「是否有更晚的报道」。',
  },
  // —— 白银之城（乐元素）：2026-12-14 11:00 CST 全球公测 ——
  {
    id: 'sp-site',
    name: '《白银之城》国服官网（SSR 标题）',
    tier: 'L0',
    kind: 'html-meta',
    api: 'https://www.silverpalace.cn/zh-cn/entrance',
    page: 'https://silverpalace.leyuansu.com/',
    games: ['silverpalace'],
    verifies: ['release'],
    news_freshness: false,
    fixture: 'sources/silverpalace-site.html',
    strict: true,
    note:
      'SSR 页，<title>/og:title 直接写「《白银之城》——全球公测定档12月14日！」；' +
      'api 用国服入口 /zh-cn/entrance，page 给 canonical silverpalace.leyuansu.com。' +
      '海外站 silverpalace.elementagames.com 的标题是英文「Silver Palace - 12/14 GLOBAL LAUNCH」，' +
      'extractDayClaims 只认「M 月 D 日」，故 strict 源只登记国服页；og:description 只有游戏简介（无日期）。',
  },
  {
    id: 'sp-appstore',
    name: 'App Store 国区（乐元素发行主体）',
    tier: 'L1',
    kind: 'itunes-lookup',
    api: 'https://itunes.apple.com/lookup?id=6758292180&country=cn',
    page: 'https://apps.apple.com/cn/app/id6758292180',
    games: ['silverpalace'],
    verifies: ['release', 'rating'],
    fixture: 'sources/itunes-silverpalace.json',
    note:
      'releaseDate 2026-12-10 = 上架/预下载开放日，比公测 12-14 早 4 天（14 天容差内）；' +
      'sellerName = Shanghai Happy Element World Technology Co., Ltd.（乐元素），可核验发行主体；' +
      '海外 id=6758292278 未登记（只作人工参考）。',
  },
  {
    id: 'sp-bwiki',
    name: 'bwiki 白银之城 WIKI（B 站官方 WIKI 平台）',
    tier: 'L2',
    kind: 'mediawiki-recent',
    api: 'https://wiki.biligame.com/byzc/api.php?action=query&list=recentchanges&rclimit=20&rcnamespace=0&format=json',
    page: 'https://wiki.biligame.com/byzc/',
    games: ['silverpalace'],
    verifies: ['news'],
    news_freshness: false,
    fixture: 'sources/bwiki-silverpalace-recent.json',
    note: '只有 /byzc/api.php 可用；recentchanges 是编辑时刻（词条活跃度），不计入新鲜度比较。',
  },
];

export const CROSSCHECK_BY_ID = new Map(CROSSCHECK_SOURCES.map((s) => [s.id, s]));
