// 多信源交叉验证 CLI：把「B 站官号之外」的权威信源抓下来，与 docs/feed.json 逐字段比对。
//
// 用法：
//   npx tsx scripts/crosscheck.ts                 # 在线抓取全部登记信源，写 data/crosscheck.json
//   npx tsx scripts/crosscheck.ts --offline        # 只用 data/fixtures/ 的裁剪快照（CI 之外、无网可跑）
//   npx tsx scripts/crosscheck.ts --game petitplanet
//   npx tsx scripts/crosscheck.ts --strict         # 有 conflict 时退出码 1（供 CI 严判）
//
// 设计：任何单个信源失败都不影响其它源；报告里逐源记 ok/error。
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { CROSSCHECK_SOURCES } from '../apps/crawler/config/crosscheck.ts';
import type { CrosscheckSource } from '../apps/crawler/config/crosscheck.ts';
import { GAMES } from '../apps/crawler/config/games.ts';
import { fetchText } from '../apps/crawler/src/sources/http.ts';
import { parseByKind } from '../apps/crawler/src/sources/crosscheck/parsers.ts';
import { buildCrosscheckReport } from '../apps/crawler/src/extract/verify.ts';
import type { ParsedSource } from '../apps/crawler/src/extract/verify.ts';
import { nowCstIso } from '../apps/crawler/src/utils/datetime.ts';

const DATA_DIR = path.resolve(process.env.DATA_DIR || './data');
const FIXTURE_DIR = path.resolve('data/fixtures');
const FEED_FILE = path.resolve(process.argv.find((a) => a.startsWith('--feed='))?.slice(7) || 'docs/feed.json');
const OFFLINE = process.argv.includes('--offline');
const STRICT = process.argv.includes('--strict');
const ONLY_GAME = (() => {
  const i = process.argv.indexOf('--game');
  return i >= 0 ? process.argv[i + 1] : null;
})();

function log(...args: any[]) { console.log('[verify]', ...args); }

function readJson(file: string): any | null {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

/** 抓一个信源：JSON 类返回对象，HTML/XML 类返回字符串；失败返回 { error } */
async function loadPayload(source: CrosscheckSource): Promise<{ payload?: any; error?: string }> {
  const isJson = source.kind === 'mihoyo-cms' || source.kind === 'itunes-lookup' || source.kind === 'mediawiki-recent';
  if (OFFLINE) {
    const file = path.join(FIXTURE_DIR, source.fixture);
    if (!fs.existsSync(file)) return { error: '缺少快照 ' + source.fixture };
    const text = fs.readFileSync(file, 'utf8');
    if (!isJson) return { payload: text };
    try { return { payload: JSON.parse(text) }; } catch (e: any) { return { error: '快照不是合法 JSON: ' + e.message }; }
  }
  try {
    const text = await fetchText(source.api, { headers: { ...(source.headers || {}) }, timeoutMs: 20_000 });
    if (!isJson) return { payload: text };
    try { return { payload: JSON.parse(text) }; } catch (e: any) { return { error: '响应不是合法 JSON: ' + e.message + '（前 80 字：' + text.slice(0, 80).replace(/\s+/g, ' ') + '）' }; }
  } catch (e: any) {
    return { error: e?.message ?? String(e) };
  }
}

function aliasesOf(gameKey: string): string[] {
  const game = GAMES.find((g) => g.key === gameKey);
  return game ? [game.name, ...(game.aliases || [])].filter(Boolean) : [];
}

function statusBadge(status: string): string {
  const map: Record<string, string> = {
    agree: '✅ 一致',
    conflict: '❌ 冲突',
    feed_behind: '⏳ 我们落后',
    unverifiable: '➖ 无法核验',
    source_missing: '➖ 无该源数据',
  };
  return map[status] ?? status;
}

async function main(): Promise<void> {
  const feed = readJson(FEED_FILE);
  if (!feed?.data?.games) {
    console.error('[verify] 找不到 ' + FEED_FILE + '（先跑 npm run crawl:once 或 npm run feed:rebuild）');
    process.exitCode = 1;
    return;
  }
  const games = ONLY_GAME ? GAMES.filter((g) => g.key === ONLY_GAME) : GAMES;
  const wanted = new Set(games.map((g) => g.key));
  const sources = CROSSCHECK_SOURCES.filter((s) => s.games.some((k) => wanted.has(k)));
  if (!sources.length) {
    console.error('[verify] 没有登记覆盖这些游戏的交叉验证信源: ' + [...wanted].join(', '));
    process.exitCode = 1;
    return;
  }

  const nowIso = nowCstIso();
  log('模式', OFFLINE ? '离线快照' : '在线抓取', '| 信源', sources.length, '个 | feed', FEED_FILE);

  const parsed: ParsedSource[] = [];
  for (const source of sources) {
    // 一个源可能覆盖多款游戏（全站 RSS / 垂媒列表）：只抓一次，但按游戏各解析一次，
    // 别名过滤必须用「该游戏」的别名，否则白银之城这类新游会被星布谷地的别名过滤成 0 条。
    const gameKeys = source.games.filter((k) => wanted.has(k));
    const targets = gameKeys.length ? gameKeys : [source.games[0]];
    const loaded = await loadPayload(source);
    if (loaded.error) {
      for (const gameKey of targets) {
        parsed.push({ source_id: source.id, game_key: gameKey, ok: false, error: loaded.error, items: [], claims: [] });
      }
      log('  ' + source.id.padEnd(16) + source.tier + '  抓取失败: ' + loaded.error);
      continue;
    }
    for (const gameKey of targets) {
      const one = parseByKind(source, loaded.payload, nowIso, aliasesOf(gameKey));
      parsed.push({ ...one, game_key: gameKey });
      log('  ' + source.id.padEnd(16) + source.tier + '  ' + (targets.length > 1 ? gameKey.padEnd(11) + ' ' : '') +
        'ok=' + (one.ok ? 'Y' : 'N') +
        ' 条目=' + String(one.items.length).padStart(3) + ' 主张=' + one.claims.length +
        (one.error ? '  ' + one.error : ''));
    }
    await new Promise((r) => setTimeout(r, 400));
  }

  const report = buildCrosscheckReport(feed, parsed, sources, nowIso);
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const outFile = path.join(DATA_DIR, 'crosscheck.json');
  fs.writeFileSync(outFile, JSON.stringify(report, null, 2));

  for (const game of report.games) {
    log('');
    log('■ ' + game.game_name + ' (' + game.key + ')  ' + (game.ok ? '无冲突' : '存在冲突'));
    for (const check of game.checks) {
      const claims = check.claims.map((c) => c.source_id + '=' + c.value + '(' + c.status + ')').join('  ');
      log('   ' + check.field.padEnd(13) + ' feed=' + String(check.feed_value ?? '-').padEnd(24) +
        statusBadge(check.status) + (claims ? '  ← ' + claims : ''));
      if (check.note) log('   ' + ' '.repeat(13) + '注：' + check.note);
    }
    for (const note of game.notes) log('   ' + '补充：' + note);
  }

  log('');
  log('汇总：conflicts=' + report.conflicts + ' feed_behind=' + report.feed_behind + ' ok=' + report.ok + ' → ' + outFile);
  if (STRICT && !report.ok) {
    console.error('[verify] 严格模式下存在冲突，退出码 1');
    process.exitCode = 1;
  }
}

main().catch((e) => { console.error('[verify] 失败:', e); process.exitCode = 1; });
