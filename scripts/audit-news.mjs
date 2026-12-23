import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// 用法：npm run audit:news（--strict 时 med 也视为失败）；报告写 data/audit-news.json。
// 只读产物（docs/feed.json + data/*.json），不联网、不改数据。
const ROOT = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const readJson = (p, fallback) => { try { return JSON.parse(fs.readFileSync(ROOT + p, 'utf8')); } catch { return fallback; } };
const feed = JSON.parse(fs.readFileSync(ROOT + '/docs/feed.json', 'utf8'));
const health = readJson('/data/health.json', {});
const external = readJson('/data/external-news.json', { items: [], dropped: [], sources: [] });
const cross = readJson('/data/crosscheck.json', { games: [], checks: [] });
const now = Date.now();
const ALIASES = {
  genshin: ['原神', 'Genshin'], zzz: ['绝区零', 'ZZZ'], hsr: ['崩坏：星穹铁道', '星穹铁道', '崩铁', 'HSR'],
  petitplanet: ['星布谷地', 'Petit Planet'], nexusanima: ['崩坏：因缘精灵', '因缘精灵', 'Nexus Anima'],
  arknights: ['明日方舟', 'Arknights'], endfield: ['明日方舟：终末地', '明日方舟终末地', '终末地', 'Endfield'],
  wutheringwaves: ['鸣潮', 'Wuthering Waves'], bluearchive: ['蔚蓝档案', '碧蓝档案', 'Blue Archive'],
  azurpromilia: ['蓝色星原：旅谣', '蓝色星原', 'Azur Promilia'], silverpalace: ['白银之城', 'Silver Palace'],
  azurlane: ['碧蓝航线', 'Azur Lane'], yh: ['异环', 'Neverness to Everness', 'Ananta'],
};
// 联动 / 互提是正常内容
const CROSS_OK = /联动|×|新华网|合作|互|KFC|必胜客|周年|TGA|展会|音乐会|致谢/;
// 同一游戏名下互不误判：去掉所有「自己的名字/别名」后再看别家
function ownTokens(key) {
  const g = feed.data.games.find((x) => x.key === key);
  return [g.game_name, ...(ALIASES[key] || [])].sort((a, b) => b.length - a.length);
}
function stripOwn(text, key) {
  let s = text;
  for (const t of ownTokens(key)) if (t) s = s.split(t).join('');
  return s;
}
function normTitle(t) {
  return String(t || '').replace(/#[^#\n]{1,30}#/g, '').replace(/[\p{P}\p{S}\p{Emoji_Presentation}\u200b-\u200d\ufe0f\s]/gu, '').toLowerCase();
}
const STRICT = process.argv.includes('--strict');
const report = { generated_at: feed.generated_at, now: new Date(now).toISOString(), games: [], findings: [], summary: {} };
const findings = report.findings;
const add = (sev, game, code, msg, sample) => findings.push({ sev, game, code, msg, sample: sample || null });
const EXT_EXPECT = { 'planet-cms:': 'petitplanet', 'sp-site:': 'silverpalace' };

for (const g of feed.data.games) {
  const key = g.key;
  const news = feed.news.filter((n) => n.game_key === key);
  const extNews = news.filter((n) => /^(planet-cms:|sp-site:)/.test(n.id));
  const row = {
    key, name: g.game_name, stage: g.stage, news: news.length, official_news: extNews.length,
    latest: news[0]?.published_at || null, oldest: news[news.length - 1]?.published_at || null,
    up: (g.up_banners || []).map((b) => b.label + '[' + (b.characters || []).join('、') + ']' + (b.confidence || '')),
    chars: g.current_up_characters || [], curios: (g.seasonal_curios || []).map((c) => c.pool_name + '(' + c.status + ')'),
    events: (g.events || []).map((e) => e.title + '(' + e.status + ')'),
    current_version: g.current_version, next_version: g.next_version,
  };
  report.games.push(row);

  // —— 条目级 ——
  const daySeen = new Map();
  const allSeen = new Map();
  for (const n of news) {
    const title = String(n.title || '');
    const text = title + '\n' + String(n.summary || '');
    const at = new Date(n.published_at).getTime();
    if (!title.trim()) add('high', key, 'empty-title', '标题为空', n.id);
    if (!n.url || !/^https?:\/\//.test(n.url)) add('high', key, 'bad-url', '链接不是 http(s): ' + n.url, title.slice(0, 40));
    if (!Number.isFinite(at)) add('high', key, 'bad-time', '发布时间无法解析: ' + n.published_at, title.slice(0, 40));
    else if (at > now + 3600_000) add('high', key, 'future-time', '发布时间晚于当前时间: ' + n.published_at, title.slice(0, 40));
    if (at < now - 150 * 86400_000) add('low', key, 'very-old', '超过 150 天的旧闻仍在 feed: ' + n.published_at.slice(0, 10), title.slice(0, 40));
    if (/<\/?[a-z][^>]*>/i.test(text)) add('high', key, 'html-in-text', '标题/摘要里有 HTML 标签', title.slice(0, 50));
    if (/\uFFFD/.test(text)) add('high', key, 'mojibake', '出现替换字符 U+FFFD（疑似编码损坏）', title.slice(0, 50));
    if (title.length > 80) add('low', key, 'long-title', '标题异常长（' + title.length + ' 字）', title.slice(0, 60));
    if (/^https?:\/\//.test(title.trim())) add('med', key, 'title-is-url', '标题就是链接（疑似解析异常）', title.slice(0, 60));
    // 跨游戏提及：先剥掉自己的名字/别名，再看别家（避免「明日方舟：终末地」命中「明日方舟」）
    const stripped = stripOwn(text, key);
    for (const [otherKey, aliases] of Object.entries(ALIASES)) {
      if (otherKey === key) continue;
      const hit = aliases.find((a) => a.length >= 2 && stripped.includes(a));
      if (hit && !CROSS_OK.test(text)) add('med', key, 'cross-mention', '内容提到另一款游戏「' + hit + '」', title.slice(0, 50));
    }
    // 官网条目必须挂在正确的游戏下，且链接域名与来源一致
    for (const [prefix, expectKey] of Object.entries(EXT_EXPECT)) {
      if (n.id.startsWith(prefix) && key !== expectKey) add('high', key, 'external-misattributed', '官网条目 ' + prefix + ' 挂到了错误游戏', title.slice(0, 40));
    }
    if (n.id.startsWith('planet-cms:') && !/planet\.mihoyo\.com/.test(n.url)) add('med', key, 'bad-external-url', '星布谷地官网条目链接不是 planet.mihoyo.com', n.url);
    if (n.id.startsWith('sp-site:') && !/silverpalace\.cn/.test(n.url)) add('med', key, 'bad-external-url', '白银之城官网条目链接不是 silverpalace.cn', n.url);
    // 同日重复
    const k = normTitle(title);
    if (k) {
      const dayKey = n.published_at.slice(0, 10) + '|' + k;
      if (daySeen.has(dayKey)) add('med', key, 'dup-same-day', '同一天出现两条同标题（可能与 ' + daySeen.get(dayKey).slice(0, 26) + '）', title.slice(0, 44));
      else daySeen.set(dayKey, n.id);
      if (allSeen.has(k)) add('low', key, 'dup-cross-day', '跨天出现同标题（可能与 ' + allSeen.get(k).slice(0, 12) + ' 同系列/重复）', title.slice(0, 44));
      else allSeen.set(k, n.id);
    }
    // 泛化标题（B 站长文首行被当标题，卡片上看不出是什么）
    if (/^(各位亲爱的指挥官[：:]?|亲爱的[^，。]{0,6}[：:]?|【[^】]{2,10}】|#?[^#\s]{1,12}#?)?[：:]$/.test(title.trim()) || /^各位亲爱的指挥官[：:]?$/.test(title.trim())) {
      add('low', key, 'generic-title', '标题是泛化称呼（长文首行），卡片上看不出内容', title.trim().slice(0, 30));
    }
  }

  // —— 卡池 / 活动 / 版本 ——
  for (const b of g.up_banners || []) {
    const s = b.start_at ? new Date(b.start_at).getTime() : null;
    const e = b.end_at ? new Date(b.end_at).getTime() : null;
    if (s && e && e < s) add('high', key, 'bad-banner-window', '卡池结束早于开始: ' + b.label, b.label);
    if (!b.characters || !b.characters.length) add('med', key, 'no-up-char', '卡池没有 UP 角色: ' + b.label, b.label);
    if (b.status === '进行中' && e && e < now) add('med', key, 'stale-active', '标记进行中但结束时间已过: ' + b.label, b.label);
    if (b.confidence === 'low') add('low', key, 'low-confidence', '卡池置信度 low（单源/待核实）: ' + b.label, (b.characters || []).join('、'));
  }
  for (const c of g.seasonal_curios || []) {
    const s = c.start_at ? new Date(c.start_at).getTime() : null;
    const e = c.end_at ? new Date(c.end_at).getTime() : null;
    if (s && e && e < s) add('high', key, 'bad-curio-window', '外观奖池结束早于开始: ' + c.pool_name, c.pool_name);
    if (!c.items || !c.items.length) add('med', key, 'curio-no-items', '外观奖池没有物件: ' + c.pool_name, c.pool_name);
  }
  for (const ev of g.events || []) {
    const s = ev.start_at ? new Date(ev.start_at).getTime() : null;
    const e = ev.end_at ? new Date(ev.end_at).getTime() : null;
    if (s && e && e < s) add('high', key, 'bad-event-window', '活动结束早于开始: ' + ev.title, ev.title);
    if (ev.status === '进行中' && e && e < now - 86_400_000) add('med', key, 'stale-event', '活动标记进行中但已结束超 1 天: ' + ev.title, ev.title);
    if (ev.status === '即将开始' && s && s < now - 86_400_000) add('med', key, 'missed-event', '标记即将开始但开始时间已过超 1 天: ' + ev.title, ev.title);
  }
  // 协定卡池（异环）也参与 current_up_characters，检查时一并纳入
  const bannerChars = new Set([...(g.up_banners || []), ...(g.pact_banners || [])].flatMap((b) => b.characters || []));
  for (const c of g.current_up_characters || []) if (!bannerChars.has(c)) add('med', key, 'char-mismatch', 'current_up_characters 有卡池里没有的角色: ' + c, c);
  if (g.stage === 'live' && !g.download?.available) add('med', key, 'live-no-download', 'live 游戏未开放下载');
  if (g.stage === 'prelaunch' && g.download?.available) add('med', key, 'prelaunch-download', 'prelaunch 游戏却开放下载');
  if (/暂未获取|undefined|null|NaN/.test(String(g.current_version || ''))) add('med', key, 'bad-version', 'current_version 异常: ' + g.current_version);
  if (!news.length) add('high', key, 'no-news', '该游戏一条资讯都没有');
  // 最新资讯是否过旧
  const latestMs = news[0] ? new Date(news[0].published_at).getTime() : 0;
  if (latestMs && now - latestMs > 7 * 86400_000) add('med', key, 'stale-game', '该游戏最新资讯已超过 7 天: ' + news[0].published_at.slice(0, 10), news[0].title.slice(0, 40));
}

// —— 全局 ——
const feedIds = new Set(feed.news.map((n) => n.game_key + '|' + n.id));
const extItems = external.items || [];
// feed.news 有 500 条总量上限（每游戏保底最近 5 条 + 其余按时间）：比 feed 里最旧一条还旧的条目被截掉属正常
const newsCapReached = feed.news.length >= 500;
const oldestFeedMs = feed.news.reduce((min, n) => Math.min(min, new Date(n.published_at).getTime() || Infinity), Infinity);
for (const it of extItems) {
  if (!feedIds.has(it.game_key + '|' + it.id)) {
    const droppedSelf = (external.dropped || []).find((d) => d.id === it.id && d.game_key === it.game_key);
    if (droppedSelf) continue;
    const atMs = new Date(it.published_at).getTime();
    // 该游戏在 feed 里已有 ≥5 条比它更新的资讯 → 它落在「每游戏保底最近 5 条」之外，被 500 总量上限截断属正常
    const newerSameGame = feed.news.filter((n) => n.game_key === it.game_key && new Date(n.published_at).getTime() >= atMs).length;
    if (newsCapReached && (atMs <= oldestFeedMs || newerSameGame >= 5)) {
      add('low', it.game_key, 'external-truncated', '官网条目因 feed.news 500 条上限被截断（正常）: ' + it.title.slice(0, 36), it.id);
    } else {
      add('high', it.game_key, 'external-missing', '官网条目既不在 feed 里也没被记为去重: ' + it.title.slice(0, 40), it.id);
    }
  }
}
const dupIds = {};
for (const n of feed.news) { const k = n.game_key + '|' + n.id; dupIds[k] = (dupIds[k] || 0) + 1; }
const dupIdList = Object.entries(dupIds).filter(([, c]) => c > 1);
report.summary = {
  games: feed.data.games.length, news: feed.news.length,
  external_items: (external.items || []).length, external_dropped: (external.dropped || []).length,
  external_sources: (external.sources || []).map((s) => s.id + '=' + s.candidates + (s.ok ? '' : '!ERR')),
  findings: findings.length,
  by_sev: findings.reduce((acc, f) => { acc[f.sev] = (acc[f.sev] || 0) + 1; return acc; }, {}),
  by_code: findings.reduce((acc, f) => { acc[f.code] = (acc[f.code] || 0) + 1; return acc; }, {}),
  dup_ids: dupIdList.length,
  health: { status: health.status, failed_games: health.failed_games, next_node_missing: health.next_node_missing, news_sources: health.news_sources, news_dropped: health.news_dropped },
  crosscheck: { ok: cross.ok, conflicts: cross.conflicts, feed_behind: cross.feed_behind, games: (cross.games || []).map((g) => g.key + ':' + (g.ok ? 'ok' : 'CONFLICT') + ':' + g.checks.map((c) => c.field + '=' + c.status).join(',')) },
};
console.log(JSON.stringify(report.summary, null, 1));
const sevOrder = { high: 0, med: 1, low: 2 };
console.log('\n===== 逐游戏 =====');
for (const g of report.games) console.log(g.key.padEnd(16), 'news=' + String(g.news).padStart(3), '官网=' + String(g.official_news).padStart(2), 'latest=' + String(g.latest || '-').slice(0, 16), '| version=' + g.current_version + ' | up=' + g.up.join(';') || '');
console.log('\n===== 问题明细 =====');
for (const f of findings.sort((a, b) => sevOrder[a.sev] - sevOrder[b.sev])) {
  console.log('[' + f.sev.toUpperCase() + '] ' + f.game + ' ' + f.code + ' :: ' + f.msg + (f.sample ? ' || ' + String(f.sample).replace(/\n/g, ' ').slice(0, 60) : ''));
}
fs.writeFileSync(path.join(ROOT, 'data', 'audit-news.json'), JSON.stringify(report, null, 1));
const bad = findings.filter((f) => f.sev === 'high' || (STRICT && f.sev === 'med'));
console.log('\n报告已写 data/audit-news.json；high=' + findings.filter((f) => f.sev === 'high').length + ' med=' + findings.filter((f) => f.sev === 'med').length + ' low=' + findings.filter((f) => f.sev === 'low').length);
if (bad.length) { console.error('[audit] 存在需要处理的资讯问题 ' + bad.length + ' 项'); process.exitCode = 1; }
