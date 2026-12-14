// 外部资讯源（官网公告 / 新闻列表）→ feed.news 的 NewsItem。
// 与「卡池信源」(pools/) 和「外观奖池信源」(curios/) 并列：这类源只产出「资讯条目」，
// 不参与卡池裁决，也不写 data/store.json（B 站动态库存），而是走 data/external-news.json 落盘：
//   · 抓取时（index.ts）在线采集 → mergeExternalNews 与 B 站动态合并 → 写 data/external-news.json；
//   · 离线重建（rebuild.ts）直接读这份落盘文件，保证干净 clone 上 feed:rebuild 可复现。
// 为什么要官网资讯源：《星布谷地》B 站官号不转发官网的「同人周边指引」「旅行季卡说明」这类公告，
// 只靠 B 站会让 feed 永远落后于官网（verify:facts 的 feed_behind 就是这么来的）。
import type { NewsItem } from '../../extract/normalize.ts';
import type { SourceContext } from '../../pools/types.ts';

export interface ExternalNewsSource {
  /** 信源 id（日志与去重审计用） */
  id: string;
  /** 覆盖的 game key（与 config/games.ts 对应） */
  game_key: string;
  /** 人读来源名（写进 NewsItem.source_name） */
  label: string;
  /** 采集并归一化成 NewsItem；失败抛错，由调用方兜底（单个源失败不影响其它源） */
  collect(ctx: SourceContext): Promise<NewsItem[]>;
}
