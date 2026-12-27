// 回归：官方影像必须收录该官号的全部官方视频（含 EP / Vlog / 高光 / 幕后等未分类视频），
// 按发布时间倒序，前端每款取最新 10 条 —— 旧实现只收 classifyMedia 命中的 5 类，最新视频会被整条丢掉。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildFeed } from '../apps/crawler/src/extract/feed.ts';
import type { NewsItem } from '../apps/crawler/src/extract/normalize.ts';
import { GAMES } from '../apps/crawler/config/games.ts';

const NOW = Date.parse('2026-12-27T12:00:00+08:00');
const game = GAMES.find((g) => g.key === 'zzz')!;

function video(id: string, publishedAt: string, title: string): NewsItem {
  return {
    id,
    game_key: game.key,
    game_name: game.name,
    type: 'video',
    title,
    summary: '',
    published_at: publishedAt,
    url: 'https://www.bilibili.com/video/' + id,
    bvid: id,
    cover: 'https://i0.hdslb.com/' + id + '.jpg',
    duration: '01:00',
    images: [],
    source_mid: game.mid,
    source_name: game.name,
  };
}

test('官方影像：未分类的官方视频（EP / Vlog / 高光）不被丢弃，归 other（官方视频）并按时间倒序', () => {
  const items: NewsItem[] = [
    // 12 条视频：最新的 3 条都是旧 classifyMedia 不认的（EP / Vlog / 高光），PV 反而更旧
    video('BVnew0000001', '2026-12-26T12:00:00+08:00', '《丽都导览·Vlog版》'),
    video('BVnew0000002', '2026-12-19T12:00:00+08:00', '《绝区零》耀嘉音EP | 十万次心跳'),
    video('BVnew0000003', '2026-12-08T12:00:00+08:00', '决战时刻 | 昼火不熄'),
    video('BVnew0000004', '2026-12-05T12:09:00+08:00', '《绝区零》挽昼高光展示 | 以『挽昼』之名'),
    video('BVnew0000005', '2026-12-01T12:00:00+08:00', 'ZTALK | 挽昼设计幕后'),
    video('BVnew0000006', '2026-11-30T12:00:00+08:00', '《绝区零》挽昼EP | Triple Threat'),
    video('BVnew0000007', '2026-11-29T12:00:00+08:00', '角色演示 | 挽昼'),
    video('BVnew0000008', '2026-11-28T12:00:00+08:00', '《绝区零》短片 | 最后的旅途'),
    video('BVnew0000009', '2026-11-27T12:00:00+08:00', '《绝区零》2.0版本PV | 新的旅程'),
    video('BVnew0000010', '2026-11-26T12:00:00+08:00', '《绝区零》2.0版本前瞻特别节目'),
    video('BVnew0000011', '2026-11-25T12:00:00+08:00', '《绝区零》PV | 宣传片'),
    video('BVnew0000012', '2026-11-24T12:00:00+08:00', '《绝区零》其他视频'),
  ];
  const feed = buildFeed(items, [game], {}, { now: NOW });
  const media = (feed.media.items as any[]).filter((m) => m.game_key === 'zzz');
  assert.equal(media.length, 12, '12 条官方视频全部进入 media.items，不能因分类不到而丢');
  // 按发布时间倒序
  for (let i = 1; i < media.length; i += 1) {
    assert.ok(Date.parse(media[i - 1].published_at) >= Date.parse(media[i].published_at), 'media 必须按发布时间倒序');
  }
  // 最新一条（旧分类器返回 null 的 Vlog）必须排在最前，且归 other
  assert.equal(media[0].title, '《丽都导览·Vlog版》');
  assert.equal(media[0].category, 'other');
  assert.equal(media[0].category_label, '官方视频');
  // 原分类保留
  const pv = media.find((m) => m.title.includes('版本PV'))!;
  assert.equal(pv.category, 'version_pv');
  assert.equal(pv.category_label, '版本 PV');
  const preview = media.find((m) => m.title.includes('前瞻特别节目'))!;
  assert.equal(preview.category, 'preview_program');
  // 分类表与 UI 元数据：other 已登记，每款展示上限 10
  assert.ok((feed.media.categories as any[]).some((c) => c.id === 'other' && c.label === '官方视频'));
  const section = (feed.ui.sections as any[]).find((s) => s.id === 'game-status')!;
  assert.equal(section.props.embedded_media.limit_per_game, 10);
  assert.ok(section.props.embedded_media.categories.includes('other'));

  // 前端每款取前 10 条 = 最新的 10 条（最早 2 条被截掉）
  const top10 = media.slice(0, 10).map((m) => m.title);
  assert.equal(top10.length, 10);
  assert.equal(top10[0], '《丽都导览·Vlog版》');
  assert.ok(!top10.includes('《绝区零》其他视频'));
});
