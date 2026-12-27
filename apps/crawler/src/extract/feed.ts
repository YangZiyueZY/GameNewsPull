import type { NewsItem } from './normalize.ts';
import { classifyMedia } from './normalize.ts';
import { GAMES } from '../../config/games.ts';
import type { GameConfig } from '../../config/games.ts';
import { PUBLISHERS, PUBLISHER_BY_KEY } from '../../config/publishers.ts';
import { buildBanners, parseBannerAnnouncements } from './banners.ts';
import type { BannerOutput } from './banners.ts';
import { buildEvents, birthdayItems } from './calendar.ts';
import type { BirthdayBook } from './calendar.ts';
// 时间一律走统一时间源（东八区，且不依赖进程时区）
import { cstDayDiff, cstDayKey, cstParts, fromCstParts, toCstIso } from '../utils/datetime.ts';

// 卡池抽取已迁到 extract/banners.ts，这里保持既有 import 兼容
export { buildBanners } from './banners.ts';
// RSS 实现已迁到 extract/rss.ts，这里保持既有 import 兼容
export { buildRss } from './rss.ts';

const MEDIA_CATS: Record<string, string> = {
  version_pv: '版本 PV',
  character_pv: '角色 PV',
  preview_program: '版本前瞻',
  short_film: '动画短片',
  promotional_pv: '宣传影像',
  // 未命中上面几类的官方视频（EP / Vlog / 高光 / 幕后 / 活动视频等）也属于官方影像，
  // 只作展示标签，不能因为分类不到就整条丢掉。
  other: '官方视频',
};

const NOISE_RE = /抽奖|中奖|恭喜@|已私信|开奖|兑换码|转发抽/;
const UPCOMING_RE = /即将|将于|预约|前瞻|揭幕|敬请期待|上线预告|开启预告/;
const LIVE_RE = /现已|已开启|已上线|更新说明|更新公告|正式上线|版本内容说明|维护更新/;

// 非版本内容（活动 / 快闪 / 演出 / 装扮 / 卡池…）的词：出现在「某内容将于某日上线」的整句里时，
// 这句就不是「版本上线」语句。旧实现只测了名字本身，把「暖冬欢趣乐园游」活动、「玲珑心愿」快闪、
// 终末回响演出、星云伊欧装扮都当成了版本。
const NON_VERSION_CONTEXT_RE = /活动|关卡|合约|测试|联动|预售|周边|手办|音乐会|展览|问卷|兑换码|福利|签到|抽奖|直播|特别节目|前瞻|嘉年华|巡礼|预约|节日|声优|访谈|短片|表情包|演出|快闪|庆典|纪念|装扮|时装|皮肤|外观|主题|卡池|祈愿|寻访|跃迁|唤取|招募|礼包|礼盒|上架|在售|开售|返场|复刻|篇章|年度|专场|回响|家具|盲盒|特卖|礼遇|网页/;
const NON_VERSION_NAME_RE = /活动|关卡|合约|测试|联动|预售|周边|手办|音乐会|展览|问卷|兑换码|福利|签到|抽奖|直播|节目|前瞻|嘉年华|巡礼|预约|节日|声优|访谈|短片|表情包|演出|快闪|庆典|纪念|装扮|时装|皮肤|外观|主题|卡池|祈愿|寻访|跃迁|唤取|招募|礼包|礼盒|复刻|篇章|年度|专场|回响|家具|盲盒|特卖|礼遇/;

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

interface VersionNames {
  /** 数字版本号 → 官方版本名（如 7.3 → 她所眷爱的世界） */
  byNum: Map<string, string>;
  /** 官方以「X」版本相称的非数字版本名（如 穿越甚大蘑境与你相逢 / 星跃始动） */
  names: Set<string>;
}

/** 从全部动态里收集官方版本名，用于补全「7.3版本「她所眷爱的世界」」这类展示名。 */
function collectVersionNames(items: NewsItem[]): VersionNames {
  const byNum = new Map<string, string>();
  const names = new Set<string>();
  for (const it of items) {
    const text = `${it.title}\n${it.summary}`;
    for (const m of text.matchAll(/(\d+\.\d+)\s*版本\s*(?:PV)?\s*[:：]?\s*[「『]([^」』]{2,30})[」』]/g)) {
      if (!NON_VERSION_NAME_RE.test(m[2])) byNum.set(m[1], m[2]);
    }
    // 视频标题写法：「1.0版本PV | 焚尽灰姑娘」
    for (const m of text.matchAll(/(\d+\.\d+)\s*版本(?:PV)?\s*[|｜]\s*([^\s|｜:：，。,;；]{1,24})/g)) {
      if (!NON_VERSION_NAME_RE.test(m[2]) && !byNum.has(m[1])) byNum.set(m[1], m[2]);
    }
    for (const m of text.matchAll(/[「『]([^」』]{2,30})[」』]\s*(\d+\.\d+)\s*版本/g)) {
      if (!NON_VERSION_NAME_RE.test(m[1]) && !byNum.has(m[2])) byNum.set(m[2], m[1]);
    }
    for (const m of text.matchAll(/[「『]([^」』]{2,24})[」』]\s*版本/g)) {
      if (!NON_VERSION_NAME_RE.test(m[1])) names.add(m[1]);
    }
    for (const m of text.matchAll(/版本\s*[「『]([^」』]{2,24})[」』]/g)) {
      if (!NON_VERSION_NAME_RE.test(m[1])) names.add(m[1]);
    }
  }
  return { byNum, names };
}

interface VersionCandidate { key: string; label: string; posts: NewsItem[]; live: number; upcoming: number; firstAt: number }

export function collectVersions(items: NewsItem[]): VersionCandidate[] {
  const map = new Map<string, VersionCandidate>();
  for (const it of items) {
    const text = `${it.title}\n${it.summary}`;
    const found = new Set<string>();
    for (const m of text.matchAll(/(\d+(?:\.\d+)+)\s*版本\s*[「『]([^」』]{1,30})[」』]/g)) {
      found.add(`${m[1]}版本「${m[2]}」|${m[2]}`);
    }
    for (const m of text.matchAll(/[「『]([^」』]{3,24})[」』]\s*版本(?:PV|更新|前瞻)?/g)) {
      if (!/^\d/.test(m[1])) found.add(`「${m[1]}」版本|${m[1]}`);
    }
    for (const key of found) {
      const label = key.split('|')[0];
      const name = key.split('|')[1];
      let c = map.get(name);
      if (!c) { c = { key: name, label, posts: [], live: 0, upcoming: 0, firstAt: Number.POSITIVE_INFINITY }; map.set(name, c); }
      c.label = label;
      c.posts.push(it);
      if (LIVE_RE.test(text)) c.live++;
      if (UPCOMING_RE.test(text)) c.upcoming++;
      c.firstAt = Math.min(c.firstAt, new Date(it.published_at).getTime());
    }
  }
  return [...map.values()];
}

interface ReleaseStatement { name: string; label: string; at: number; numeric: boolean }

// 从「「X」版本将于 M月D日上线」这类句子直接解析版本与上线时间
// 卡池/祈愿公告不是「版本上线」
const GACHA_STATEMENT_RE = /祈愿|卡池|寻访|跃迁|调频|招募|集录/;

// 话题标签里的版本号：#原神7.2版本# → 7.2（官方自己打的标签最权威）
const TOPIC_VERSION_RE = /#([^#\n]{1,24})#/g;
const VERSION_IN_TAG_RE = /(\d+\.\d+)\s*版本/;

interface TopicVersion { version: string; num: number; at: number; upcoming: boolean }

function collectTopicVersions(items: NewsItem[]): TopicVersion[] {
  const out: TopicVersion[] = [];
  for (const it of items) {
    const text = `${it.title}\n${it.summary}`;
    const at = new Date(it.published_at).getTime();
    const safeAt = Number.isFinite(at) ? at : 0;
    // 「前瞻/即将上线」类话题不算当前版本
    const upcoming = UPCOMING_RE.test(text) && !LIVE_RE.test(text);
    for (const tag of text.matchAll(TOPIC_VERSION_RE)) {
      const hit = tag[1].match(VERSION_IN_TAG_RE);
      if (!hit) continue;
      out.push({ version: hit[1], num: Number(hit[1]), at: safeAt, upcoming });
    }
  }
  return out.filter(t => Number.isFinite(t.num));
}

export function findReleaseStatements(items: NewsItem[]): ReleaseStatement[] {
  const { byNum, names } = collectVersionNames(items);
  const versionNum = new Map<string, string>();
  for (const [num, name] of byNum) versionNum.set(name, num);

  const out: ReleaseStatement[] = [];
  const seen = new Set<string>();
  const RE = /[「『]([^」』]{2,30})[」』][^。\n]{0,24}?((?:\d{4}年)?\d{1,2}月\d{1,2}日)[^。\n]{0,18}?(正式上线|正式开启|上线|开启|更新|登场)/g;

  for (const it of items) {
    const text = `${it.title}\n${it.summary}`;
    for (const m of text.matchAll(RE)) {
      const name = m[1];
      const num = versionNum.get(name);
      // 活动 / 快闪 / 演出 / 装扮 / 卡池等：名字或整句上下文命中即忽略
      if (NON_VERSION_NAME_RE.test(name)) continue;
      if (NON_VERSION_CONTEXT_RE.test(m[0])) continue;
      // 祈愿/卡池公告里的「华黍由仪」「呀吼吼博物志」是卡池名，不是版本名
      if (!num && GACHA_STATEMENT_RE.test(m[0])) continue;
      // 非数字版本名：官方必须以「版本」相称（「X」版本 / X版本PV / 版本「X」），
      // 或全库出现过「X」版本的正式叫法；否则只是活动/演出名。
      if (!num && !names.has(name) && !/版本/.test(m[0])) {
        const framed = new RegExp(escapeRe(name) + '\\s*(?:PV|版本)').test(text);
        if (!framed) continue;
      }
      const ym = m[2].match(/(?:(\d{4})年)?(\d{1,2})月(\d{1,2})日/);
      if (!ym) continue;
      // 用 +08:00 显式构造：旧实现走 Date(y,m,d) 本地时区，TZ 不同会得到不同的 UTC 时刻
      const nowMs = Date.now();
      const year = ym[1] ? +ym[1] : cstParts(nowMs).year;
      let at = fromCstParts(year, +ym[2], +ym[3], 12, 0);
      if (!ym[1]) {
        // 没写年份时把明显跑偏的日期挪到最近一年（跨年前后的公告）
        if (at - nowMs > 200 * 86400000) at = fromCstParts(year - 1, +ym[2], +ym[3], 12, 0);
        else if (nowMs - at > 200 * 86400000) at = fromCstParts(year + 1, +ym[2], +ym[3], 12, 0);
      }
      const label = num ? `${num}版本「${name}」` : `「${name}」版本`;
      const key = `${label}|${cstDayKey(at)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ name: num ?? name, label, at, numeric: !!num });
    }
  }
  return out;
}

export type NextVersionKind = 'version' | 'phase' | null;

export interface VersionState {
  current: VersionCandidate | null;
  next: VersionCandidate | null;
  nextRelease: number | null;
  characters: string[];
  nextKind: NextVersionKind;
}

// 未来语境：这些词出现时，更强的 X.Y版本 才可能是「下个版本」
const FUTURE_CONTEXT_RE = /即将|将于|预计|更新后|敬请期待|后续版本|下个版本|新版本/;

/**
 * 在近 45 天、带未来语境的动态里找「下一个」X.Y 版本号：
 * 比当前更高，取其中**最小**的一个（不是取最大——「4.8版本更新后到5.0版本结束前」的下一版本是 4.8）。
 * 返回原始字符串以保留小数位（5.0 不能变成 5）。
 */
function findNextVersionMention(items: NewsItem[], curNum: number, now: number): string | null {
  const cutoff = now - 45 * 86400000;
  let bestNum = Number.POSITIVE_INFINITY;
  let bestVersion: string | null = null;
  for (const item of items) {
    const at = new Date(item.published_at).getTime();
    if (!Number.isFinite(at) || at < cutoff) continue;
    const text = `${item.title}\n${item.summary}`;
    if (!FUTURE_CONTEXT_RE.test(text)) continue;
    for (const m of text.matchAll(/(\d+\.\d+)\s*版本/g)) {
      const version = Number(m[1]);
      if (!Number.isFinite(version)) continue;
      // 当前版本号未知（非数字版本名，如「穿越甚大蘑境与你相逢」）时，不比较大小，只认官方明说的未来版本号
      if (Number.isFinite(curNum) && version <= curNum) continue;
      if (version < bestNum) { bestNum = version; bestVersion = m[1]; }
    }
  }
  return bestVersion;
}

/**
 * 没有话题标签、也没有「X版本将于…上线」语句时的当前版本兜底：
 * 只在官方近 60 天的动态里找「X.Y版本」/「X」版本的正式称呼（排除前瞻/即将语境）。
 * 不返回开始时间（firstAt=Infinity），由 buildFeed 用游戏上线日等更强锚点补，避免把 PV 日期当版本更新日。
 */
function currentFromMentions(items: NewsItem[], now: number, versionNames: VersionNames): VersionCandidate | null {
  const cutoff = now - 60 * 86400000;
  const nums = new Map<string, number>();
  const names = new Map<string, number>();
  for (const it of items) {
    const at = new Date(it.published_at).getTime();
    if (!Number.isFinite(at) || at < cutoff || at > now) continue;
    const text = `${it.title}\n${it.summary}`;
    // 前瞻/即将类动态里的版本号不算「当前版本」
    if (UPCOMING_RE.test(text) && !LIVE_RE.test(text)) continue;
    // 「4.8版本更新后到5.0版本结束前」这类未来语境里的更高版本号也不能当当前版本
    if (FUTURE_CONTEXT_RE.test(text) && !LIVE_RE.test(text)) continue;
    for (const m of text.matchAll(/(\d+\.\d+)\s*版本/g)) {
      const prev = nums.get(m[1]);
      nums.set(m[1], prev === undefined ? at : Math.min(prev, at));
    }
    for (const m of text.matchAll(/[「『]([^」』]{2,24})[」』]\s*版本/g)) {
      if (NON_VERSION_NAME_RE.test(m[1])) continue;
      const prev = names.get(m[1]);
      names.set(m[1], prev === undefined ? at : Math.max(prev, at));
    }
  }
  const bestNum = [...nums.entries()]
    .filter(([v]) => Number.isFinite(Number(v)))
    .sort((a, b) => Number(b[0]) - Number(a[0]))[0];
  if (bestNum) {
    const name = versionNames.byNum.get(bestNum[0]);
    return {
      key: bestNum[0],
      label: name ? `${bestNum[0]}版本「${name}」` : `${bestNum[0]}版本`,
      posts: [], live: 1, upcoming: 0, firstAt: Number.POSITIVE_INFINITY,
    };
  }
  const bestName = [...names.entries()].sort((a, b) => b[1] - a[1])[0];
  if (bestName) {
    return { key: bestName[0], label: `「${bestName[0]}」版本`, posts: [], live: 1, upcoming: 0, firstAt: Number.POSITIVE_INFINITY };
  }
  return null;
}

export function extractVersion(items: NewsItem[], gameKey?: string, nowMs: number = Date.now()): VersionState {
  const now = nowMs;
  const statements = findReleaseStatements(items);
  const topics = collectTopicVersions(items);
  const officialBanners = parseBannerAnnouncements(items);
  const versionNames = collectVersionNames(items);
  const versionLabel = (version: string): string => {
    const name = versionNames.byNum.get(version);
    return name ? `${version}版本「${name}」` : `${version}版本`;
  };

  const msOf = (iso: string | null): number | null => {
    if (!iso) return null;
    const ms = new Date(iso).getTime();
    return Number.isFinite(ms) ? ms : null;
  };
  const poolStarts = (version: string | null): number[] => officialBanners
    .filter(b => (!version || b.version === version) && b.start)
    .map(b => msOf(b.start))
    .filter((ms): ms is number => ms !== null)
    .sort((a, b) => a - b);

  // ① 当前版本：话题标签 #原神7.2版本# 最权威，「前瞻/即将」不算当前版本
  const liveTopic = topics.filter(t => !t.upcoming).sort((a, b) => b.num - a.num || b.at - a.at)[0] ?? null;
  const upcomingTopic = liveTopic
    ? topics.filter(t => t.num > liveTopic.num).sort((a, b) => a.num - b.num || a.at - b.at)[0] ?? null
    : null;

  let current: VersionCandidate | null = null;
  let next: VersionCandidate | null = null;
  let nextRelease: number | null = null;
  let nextKind: NextVersionKind = null;

  if (liveTopic) {
    // 版本开始时间锚点：官方「X版本将于…上线」语句 → 卡池公告开池时间。
    // 不再用话题首发时间兜底：话题往往在版本前瞻/PV 当天就出现，比真实更新日早一两周。
    const stmt = statements.filter(s => s.numeric && s.name === liveTopic.version).sort((a, b) => a.at - b.at)[0];
    const poolStart = poolStarts(liveTopic.version)[0];
    current = {
      key: liveTopic.version,
      label: versionLabel(liveTopic.version),
      posts: [],
      live: 1,
      upcoming: 0,
      firstAt: stmt ? stmt.at : (poolStart ?? Number.POSITIVE_INFINITY),
    };
  }

  if (!current) {
    // 没有话题标签时回退到「X版本将于…上线」语句
    const past = statements.filter(s => s.at <= now).sort((a, b) => {
      const an = a.numeric ? Number(a.name) : NaN;
      const bn = b.numeric ? Number(b.name) : NaN;
      if (Number.isFinite(an) && Number.isFinite(bn) && an !== bn) return bn - an;
      return b.at - a.at;
    });
    if (past[0]) current = { key: past[0].name, label: past[0].label, posts: [], live: 1, upcoming: 0, firstAt: past[0].at };
  }

  if (!current) {
    // 既无话题标签也无上线语句（新游/不报版本号的游戏）：只认官方动态里明确写出的「X版本」「X」版本
    current = currentFromMentions(items, now, versionNames);
  }

  const curNum = current ? Number(String(current.label).match(/(\d+\.\d+)/)?.[1] ?? NaN) : NaN;

  // ② 下个版本（高版本号）：话题标签 → 未来的「X版本将于…上线」语句 → 未来语境里更高的 X.Y版本
  if (upcomingTopic) {
    const stmt = statements
      .filter(s => s.numeric && s.name === upcomingTopic.version && s.at > now)
      .sort((a, b) => a.at - b.at)[0];
    const poolStart = poolStarts(upcomingTopic.version)[0];
    next = {
      key: upcomingTopic.version,
      label: versionLabel(upcomingTopic.version),
      posts: [],
      live: 0,
      upcoming: 1,
      firstAt: stmt?.at ?? poolStart ?? Number.POSITIVE_INFINITY,
    };
    nextRelease = stmt?.at ?? poolStart ?? null;
    nextKind = 'version';
  } else {
    const future = statements.filter(s => s.at > now).sort((a, b) => a.at - b.at);
    const guess = future.find(s => s.label !== current?.label) ?? null;
    if (guess) {
      next = { key: guess.name, label: guess.label, posts: [], live: 0, upcoming: 1, firstAt: guess.at };
      nextRelease = guess.at;
      nextKind = 'version';
    } else {
      // 没有当前版本名时不猜下个版本号（避免把活动/旧版本里的数字当版本）
      const higher = current ? findNextVersionMention(items, curNum, now) : null;
      if (higher) {
        next = { key: higher, label: versionLabel(higher), posts: [], live: 0, upcoming: 1, firstAt: Number.POSITIVE_INFINITY };
        nextKind = 'version';
      }
    }
  }

  // ③ 没有更高版本时：退化为「未开始的卡池期次」（label 形如「7.2 第 2 期」）
  if (!next) {
    const banners: BannerOutput[] = gameKey ? buildBanners(gameKey, items, now) : [];
    const upcoming = banners
      .filter(b => b.status === '未开始' && b.start_at)
      .map(b => ({ banner: b, at: msOf(b.start_at) }))
      .filter((x): x is { banner: BannerOutput; at: number } => x.at !== null)
      .sort((a, b) => a.at - b.at)[0];
    if (upcoming) {
      const versionNum = current ? String(current.label).match(/(\d+\.\d+)/)?.[1] ?? null : null;
      next = {
        key: upcoming.banner.label,
        label: versionNum ? `${versionNum} ${upcoming.banner.label}` : upcoming.banner.label,
        posts: [],
        live: 0,
        upcoming: 1,
        firstAt: upcoming.at,
      };
      nextRelease = upcoming.at;
      nextKind = 'phase';
    }
  }

  // ④ 版本开始时间锚点：官方卡池公告的开池时间（仅当已判定是「版本」，避免把同版本上下半当成新版本）
  if (next && nextKind === 'version' && nextRelease === null) {
    const candidates = officialBanners
      // 只认卡池公告里明确标注为「下个版本号」的期次；没有版本号的卡池可能仍是当前版本上下半，不能当时锚
      .filter(b => b.start && (b.version === next!.key || (Number.isFinite(curNum) && !!b.version && Number(b.version) > curNum)))
      .map(b => msOf(b.start))
      .filter((ms): ms is number => ms !== null && ms > now - 86400000)
      .sort((a, b) => a - b);
    if (candidates.length) nextRelease = candidates[0];
  }

  // ⑤ 卡池角色：只取官方公告（进行中/即将开始的期次）。
  // 旧实现「从所有「」里挑含角色/祈愿字样的词」会把「星神★阿哈」「随机角色周边」当成角色，已移除。
  const activeBanners = officialBanners
    .filter(b => b.characters.length)
    .map(b => ({ banner: b, start: msOf(b.start) ?? Number.POSITIVE_INFINITY, end: msOf(b.end) }))
    .filter(x => x.end === null || x.end >= now)
    .sort((a, b) => a.start - b.start);
  const characters: string[] = activeBanners.length ? [...activeBanners[0].banner.characters] : [];

  return { current, next, nextRelease, characters, nextKind };
}

export interface FeedExtras {
  /** 生日簿（data/birthdays.json 的 games 段），按 game key 分组 */
  birthdays?: BirthdayBook;
  /** 统一「当前时间」，便于离线重建与测试复现 */
  now?: number;
}

function buildFallbackGame(game: GameConfig, icons: Record<string, string>, generatedAt: string) {
  const publisher = PUBLISHER_BY_KEY.get(game.publisher);
  const prelaunch = game.stage === 'prelaunch';
  const releaseDate = game.release?.date ?? null;
  return {
    game_name: game.name,
    key: game.key,
    icon_url: icons[game.key] || game.icon,
    publisher_key: game.publisher,
    publisher_name: publisher?.name ?? game.publisher,
    publisher_color: publisher?.color ?? '#ffb454',
    stage: game.stage,
    official_account: {
      mid: game.official?.mid ?? game.mid,
      name: game.official?.name ?? game.name,
      url: game.official?.url ?? 'https://space.bilibili.com/' + game.mid,
    },
    download: { available: !!game.download?.available, label: game.download?.label ?? '官方下载', url: game.download?.url ?? null },
    release: { label: game.release?.label ?? '已上线', date: releaseDate, days_until: null },
    // 构建失败时不猜测活动/生日内容，宁可留空（前端会隐藏这两块）
    events: [],
    birthdays: [],
    current_version: prelaunch ? '尚未上线' : '版本资讯更新中',
    current_content: [],
    current_version_days: 0,
    current_version_started_at: null,
    next_version: prelaunch ? '待定档' : '暂未公布',
    next_version_at: null,
    next_version_kind: null,
    next_node_at: null,
    next_node_label: null,
    next_node_kind: null,
    days_to_next_node: null,
    next_content: [],
    days_to_next_version: null,
    preview_status: '尚未发布',
    preview_title: null,
    preview_start_at: null,
    preview_replay_url: null,
    preview_images: [],
    up_banners: [],
    current_up_characters: [],
    // 当季奇物（外观池）：星布谷地这类「抽/兑外观」的游戏用独立字段，默认空数组，前端整块隐藏
    seasonal_curios: [],
    sources: [],
    facts_checked_at: generatedAt,
  };
}

const BIRTHDAY_POST_RE = /生日快乐|生日贺图/;

const NEWS_CAP = 500;
/** 每款游戏至少在 feed.news 里保留的最近条数（保证安静期/预约期游戏不会因为全局 500 上限被整块挤掉） */
export const NEWS_PER_GAME_FLOOR = 5;

/**
 * 选取 feed.news 的 500 条：先按发布时间倒序，再「每款游戏保底最近 N 条 + 其余按时间填满」。
 * 背景：2026-12-23 恢复抓取时一次性补进 319 条动态，全局「按时间取前 500」把最新资讯停在 11-30 的
 * 因缘精灵整块挤出了 feed（卡片变成没有任何消息）。只按时间排无法兼顾「低频游戏」与「总量控制」。
 */
export function selectFeedNews(
  allItems: NewsItem[],
  gameKeys: string[] = GAMES.map(g => g.key),
  cap: number = NEWS_CAP,
  perGameFloor: number = NEWS_PER_GAME_FLOOR,
): NewsItem[] {
  const eligible = allItems
    .filter(i => !NOISE_RE.test(i.title) && !NOISE_RE.test(i.summary))
    .slice()
    .sort((a, b) => new Date(b.published_at).getTime() - new Date(a.published_at).getTime() || String(a.id).localeCompare(String(b.id)));
  if (eligible.length <= cap) return eligible;
  const chosen = new Set<NewsItem>();
  // ① 每款游戏保底：各自最近的 perGameFloor 条
  for (const key of gameKeys) {
    let n = 0;
    for (const it of eligible) {
      if (it.game_key !== key) continue;
      chosen.add(it);
      if (++n >= perGameFloor) break;
    }
  }
  // ② 剩余名额按全局时间倒序补齐
  for (const it of eligible) {
    if (chosen.size >= cap) break;
    chosen.add(it);
  }
  return eligible.filter(it => chosen.has(it));
}

export function buildFeed(
  allItems: NewsItem[],
  gameConfigs: GameConfig[] = GAMES,
  icons: Record<string, string> = {},
  extras: FeedExtras = {},
) {
  const now = extras.now ?? Date.now();
  // 契约 §1：主字段为东八区 ISO，另并列输出 UTC（Z）形式供只认 UTC 的消费方使用
  const generatedAt = toCstIso(now);
  const generatedAtUtc = new Date(now).toISOString();
  const birthdayBook: BirthdayBook = extras.birthdays ?? {};
  const games: any[] = [];
  const mediaItems: any[] = [];

  for (const game of gameConfigs) {
   try {
    const items = allItems.filter(i => i.game_key === game.key);
    const prelaunch = game.stage === 'prelaunch';
    // 预约游戏没有正式卡池，不能用历史/测试期数据伪装成正式版本内容
    const banners = prelaunch ? [] : buildBanners(game.key, items, now);
    const { current, next, nextRelease, characters, nextKind } = extractVersion(items, game.key, now);
    const videos = items.filter(i => i.type === 'video');
    // 生日动态单独进 birthdays 块，避免与「版本内容」重复
    const contentItems = items.filter(i => !NOISE_RE.test(i.title) && !NOISE_RE.test(i.summary)
      && !BIRTHDAY_POST_RE.test(i.title + i.summary));
    const preview = videos.find(v => classifyMedia(v) === 'preview_program');
    // 版本开始时间：官方上线语句/卡池开池时间；都没有时（新游首个版本）才退回游戏上线日。
    // 不猜 PV / 前瞻 / 话题首发日期。
    let versionStart = current && Number.isFinite(current.firstAt) ? current.firstAt : null;
    if (versionStart === null && current && game.release?.date) {
      const rm = new Date(game.release.date).getTime();
      if (Number.isFinite(rm) && rm <= now) versionStart = rm;
    }
    const nextStart = nextRelease ?? null;
    const publisher = PUBLISHER_BY_KEY.get(game.publisher);
    const events = buildEvents(game, items, now);
    const birthdays = birthdayItems(birthdayBook[game.key] ?? [], now);
    const releaseDate = game.release?.date ?? null;
    const releaseMs = releaseDate ? new Date(releaseDate).getTime() : null;
    // 天数一律按东八区日历日差算（契约 §1），不是毫秒差四舍五入
    const releaseDays = releaseMs !== null && Number.isFinite(releaseMs)
      ? Math.max(0, cstDayDiff(now, releaseMs))
      : null;

    games.push({
      game_name: game.name,
      key: game.key,
      icon_url: icons[game.key] || game.icon,
      publisher_key: game.publisher,
      publisher_name: publisher?.name ?? game.publisher,
      publisher_color: publisher?.color ?? '#ffb454',
      stage: game.stage,
      official_account: {
        mid: game.official?.mid ?? game.mid,
        name: game.official?.name ?? game.name,
        url: game.official?.url ?? `https://space.bilibili.com/${game.mid}`,
      },
      download: {
        available: !!game.download?.available,
        label: game.download?.label ?? '官方下载',
        url: game.download?.url ?? null,
      },
      release: {
        label: game.release?.label ?? '已上线',
        date: releaseDate,
        days_until: releaseDays,
      },
      events,
      birthdays,
      current_version: prelaunch ? '尚未上线' : (current ? current.label : '版本资讯更新中'),
      current_content: contentItems.slice(0, 4).map(i => (i.title.replace(/^《[^》]+》/, '').trim() || i.title)),
      current_version_days: prelaunch ? 0 : (versionStart ? Math.max(0, cstDayDiff(versionStart, now)) : 0),
      // 版本更新时间：优先官方「X 版本将于…上线」公告时刻，其次卡池公告开池时间，新游首个版本退回上线日；
      // 这是「本版本开始」的最佳可得锚点，非官方精确开服秒级时刻。
      current_version_started_at: prelaunch || versionStart === null ? null : toCstIso(versionStart),
      next_version: prelaunch ? '待定档' : (next ? next.label : '暂未公布'),
      next_version_at: prelaunch || nextStart === null ? null : toCstIso(nextStart),
      next_version_kind: prelaunch ? null : nextKind,
      // 卡池排期节点（由 pools/resolver.ts 写入）；days_to_next_node 与 next_node_at 同源
      next_node_at: null,
      next_node_label: null,
      next_node_kind: null,
      days_to_next_node: null,
      next_content: prelaunch ? [] : (next ? next.posts.slice(0, 3).map(p => p.title) : []),
      // 只在「下个版本/期次确实有官方日期」时给天数；版本未公布时不借卡池日期充数
      days_to_next_version: prelaunch || nextStart === null || nextKind === null ? null : Math.max(0, cstDayDiff(now, nextStart)),
      preview_status: preview ? '已发布' : '尚未发布',
      preview_title: preview?.title || null,
      preview_start_at: preview?.published_at || null,
      preview_replay_url: preview?.url || null,
      preview_images: preview?.cover ? [preview.cover] : [],
      up_banners: banners,
      current_up_characters: prelaunch ? [] : (banners.find(b => b.status === '进行中')?.characters ?? banners[0]?.characters ?? characters),
      seasonal_curios: [],   // 由 curios/apply.ts 在抓取管线里写入（角色卡池池之外的「当季奇物」）
      sources: items.slice(0, 6).map(i => ({ title: i.title, url: i.url, type: 'official_community', claims: [], checked_at: generatedAt })),
      facts_checked_at: generatedAt,
    });

    // 官方影像 = 该官号发布的全部视频（按发布时间倒序，前端每款取最新 10 条）。
    // 旧实现只收 classifyMedia 命中的 5 类，绝区零「丽都导览/EP/高光」、星铁「走近星穹」等最新视频全被丢掉，
    // 导致「官方影像」不是最新前 10 条；现在未分类统一归 other（官方视频）。
    for (const v of videos) {
      const category = classifyMedia(v) || 'other';
      mediaItems.push({
        id: `${game.key}:${v.bvid || v.id}`,
        game_name: game.name,
        game_key: game.key,
        category,
        category_label: MEDIA_CATS[category] || MEDIA_CATS.other,
        title: v.title,
        description: v.summary,
        version: null,
        bvid: v.bvid,
        published_at: v.published_at,
        duration: v.duration || '',
        url: v.url,
        player_url: v.bvid ? `https://player.bilibili.com/player.html?bvid=${v.bvid}` : v.url,
        poster_url: v.cover || null,
        source: { platform: 'bilibili', official_mid: game.mid, dynamic_url: v.url },
      });
    }
   } catch (e: any) {
      // 单款游戏构建失败不能阻塞全站：输出降级卡片（仍保留厂商 / 预约 / 官方账号信息）
      console.error('[feed] WARN ' + game.name + ' 构建失败，输出降级卡片:', e?.message ?? e);
      games.push(buildFallbackGame(game, icons, generatedAt));
    }
  }

  mediaItems.sort((a, b) => new Date(b.published_at).getTime() - new Date(a.published_at).getTime());

  return {
    schema_version: 4,
    generated_at: generatedAt,
    generated_at_utc: generatedAtUtc,
    // 厂商标签页：顺序由 config/publishers.ts 的 order 决定
    publishers: [...PUBLISHERS].sort((a, b) => a.order - b.order),
    ui: {
      page: { title: '二游资讯', subtitle: '基于 B 站官方账号的资讯聚合', max_width: '7xl', density: 'compact' },
      sections: [{
        id: 'game-status',
        component: 'game_status_grid',
        source: 'data.games',
        title: '版本状态',
        props: {
          columns: { base: 1, md: 2, xl: 2 },
          show_preview: true, show_up: true, show_sources: true,
          embedded_media: {
            source: 'media.items', position: 'after_preview',
            categories: Object.keys(MEDIA_CATS), limit_per_game: 10,
            layout: 'featured_compact', show_category: true, show_duration: true,
            show_player: true, empty_behavior: 'hide',
          },
        },
      }],
      components: { media_card: { primary_action: { label: '在 Bilibili 观看' }, player_field: 'player_url' } },
    },
    data: { games },
    media: { categories: Object.entries(MEDIA_CATS).map(([id, label]) => ({ id, label })), items: mediaItems },
    // 必须按发布时间倒序后再截断：否则新游戏（刚补抓的碧蓝航线）会因为排在 store 尾部而被截掉；
    // 同时每款游戏保底最近 5 条，避免大补抓后安静游戏的资讯被全局 500 上限整块挤掉（见 selectFeedNews）。
    news: selectFeedNews(allItems, GAMES.map(g => g.key)),
  };
}
