// 离线回归：feed.news 的 500 条选取（每游戏保底最近 N 条 + 其余按时间倒序补齐）。
// 2026-12-23 恢复抓取时一次性补进 319 条动态，旧的「全局按时间取前 500」把最新资讯停在 11-30 的因缘精灵整块挤掉，
// 卡片变成没有任何消息。这里锁住「保底 + 时间序 + 过滤噪声」的行为。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selectFeedNews, NEWS_PER_GAME_FLOOR } from '../apps/crawler/src/extract/feed.ts';
import type { NewsItem } from '../apps/crawler/src/extract/normalize.ts';

function mk(game: string, i: number, iso: string, title = '公告' + i): NewsItem {
  return {
    id: game + '-' + i, game_key: game, game_name: game, type: 'dynamic',
    title: title + ' #' + i, summary: '正文', published_at: iso, url: 'https://example.com/' + i,
    images: [], source_mid: '1', source_name: game,
  };
}

test('selectFeedNews：超过 500 条时，安静游戏（只有几条旧资讯）的最近条目仍被保底保留，且整体按时间倒序', () => {
  const items: NewsItem[] = [];
  // 12 款游戏各 50 条新资讯（12 月）
  const games = ['genshin', 'zzz', 'hsr', 'arknights', 'endfield', 'wutheringwaves', 'bluearchive', 'azurpromilia', 'azurlane', 'yh', 'petitplanet', 'silverpalace'];
  let seq = 0;
  for (const g of games) {
    for (let i = 0; i < 50; i++) {
      items.push(mk(g, i, new Date(Date.UTC(2026, 11, 20, 0, seq++)).toISOString()));
    }
  }
  // 因缘精灵只有 3 条 11 月的旧资讯，按纯时间排序会被挤出前 500
  const quiet = [mk('nexusanima', 1, '2026-11-30T14:00:32+08:00'), mk('nexusanima', 2, '2026-11-30T14:00:30+08:00'), mk('nexusanima', 3, '2026-11-27T18:00:00+08:00')];
  items.push(...quiet);

  const out = selectFeedNews(items, [...games, 'nexusanima']);
  assert.equal(out.length, 500);
  assert.equal(out.filter((n) => n.game_key === 'nexusanima').length, 3, '安静游戏的最新 3 条必须保底保留');
  const times = out.map((n) => new Date(n.published_at).getTime());
  for (let i = 1; i < times.length; i++) assert.ok(times[i - 1] >= times[i], '必须按发布时间倒序');
  // 其他每款游戏也至少保底 NEWS_PER_GAME_FLOOR 条
  for (const g of games) assert.ok(out.filter((n) => n.game_key === g).length >= NEWS_PER_GAME_FLOOR);
});

test('selectFeedNews：保底占用名额后仍不超过上限；噪声（抽奖/恭喜@）不进 news', () => {
  const items: NewsItem[] = [];
  for (let i = 0; i < 700; i++) items.push(mk('genshin', i, new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString()));
  items.push(mk('yh', 1, '2026-12-23T10:00:00+08:00', '互动抽奖 恭喜@某人 中奖'));
  const out = selectFeedNews(items, ['genshin', 'yh']);
  assert.equal(out.length, 500);
  assert.equal(out.filter((n) => n.game_key === 'yh').length, 0, '噪声条目不得因保底混入');
});

test('selectFeedNews：不足 500 条时原样返回（仅过滤噪声、按时间倒序）', () => {
  const items = [
    mk('genshin', 1, '2026-12-01T10:00:00+08:00'),
    mk('hsr', 1, '2026-12-02T10:00:00+08:00', '开奖公告 恭喜@a'),
    mk('yh', 1, '2026-12-03T10:00:00+08:00'),
  ];
  const out = selectFeedNews(items, ['genshin', 'hsr', 'yh']);
  assert.deepEqual(out.map((n) => n.id), ['yh-1', 'genshin-1']);
});
