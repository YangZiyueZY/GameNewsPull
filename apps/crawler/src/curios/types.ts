// 「当季奇物」模型：抽/兑出来的不是角色，而是外观物件（服饰套装 / 主题家具 / 奇兑）。
// 与角色卡池（pools/）分开建模的原因：
//   · 角色卡池的语义核心是 characters[]，奇物没有角色，硬塞进 up_banners 会被
//     「无 UP 角色」守卫丢掉，也会污染 current_up_characters；
//   · 奇物池的官方口径是「当季奇物〈名〉」，抽取入口叫「星海唤舟」、兑换入口叫「奇兑」，
//     字段与角色池不同（kind / channel / items）。
// 两者共用信源分级、ResolvedPool 的状态口径与 sources 证据链写法。
import type { SourceTier, SourceRef } from '../pools/types.ts';

/** 奇物类型（官方「概率公示」里的 probability_type 归一化） */
export type CurioKind = 'outfit' | 'furniture' | 'exchange_outfit' | 'exchange_furniture' | 'other';

export const CURIO_KIND_LABEL: Record<CurioKind, string> = {
  outfit: '服饰套装',
  furniture: '主题家具',
  exchange_outfit: '服饰奇兑',
  exchange_furniture: '家具奇兑',
  other: '当季奇物',
};

/** 获取方式：星海唤舟（抽取） / 奇兑（用币兑换） */
export type CurioChannel = 'draw' | 'exchange';

export const CURIO_CHANNEL_LABEL: Record<CurioChannel, string> = {
  draw: '星海唤舟',
  exchange: '奇兑',
};

/** 信源产出的候选（未裁决状态） */
export interface CurioCandidate {
  game_key: string;
  /** 官方池名 = 当季奇物名，如「寻梦星河」 */
  pool_name: string;
  kind: CurioKind;
  /**
   * 中文标签覆盖（可选）：默认取 CURIO_KIND_LABEL[kind]。
   * 用于官方有自己措辞、又不想往 CurioKind 枚举里加值的场景——枚举是公开 API 契约
   * （docs/api/README.md 登记了 outfit / furniture / exchange_* / other），加值会立刻造成文档漂移。
   */
  kind_name?: string | null;
  channel: CurioChannel;
  /**
   * 中文标签覆盖（可选）：默认取 CURIO_CHANNEL_LABEL[channel]。
   * 「星海唤舟 / 奇兑」是星布谷地的入口名，别的游戏（如白银之城「拾星入夜」）必须用自己的官方措辞，
   * 否则前端会把别人的入口名张冠李戴地显示出来。
   */
  channel_name?: string | null;
  /** 该期可获得的外观物件名（通常与池名同名，但结构上分开） */
  items: string[];
  version: string | null;
  start_at: string | null;
  end_at: string | null;
  /** 解析原文证据（截断） */
  evidence: string | null;
  note: string | null;
  source: SourceRef;
}

/** 写进 feed 的条目（与 up_banners 同构：状态 / 剩余天数 / 置信度 / 证据） */
export interface CurioEntry {
  id: string;
  pool_name: string;
  kind: CurioKind;
  kind_label: string;
  channel: CurioChannel;
  channel_label: string;
  items: string[];
  version: string | null;
  start_at: string | null;
  end_at: string | null;
  status: '进行中' | '未开始' | '已结束' | '时间待定';
  days_remaining: number | null;
  confidence: 'high' | 'low';
  sources: SourceRef[];
  evidence: string | null;
  note: string | null;
}

export interface CurioSource {
  id: string;
  tier: SourceTier;
  label: string;
  /** 覆盖的 game_key */
  games: string[];
  /** 官方入口（人读） */
  page: string;
  /** 抓取并解析候选；失败返回 []（不得编造） */
  collect(ctx: import('../pools/types.ts').SourceContext): Promise<CurioCandidate[]>;
}

export type CurioSourceStats = Array<{ id: string; candidates: number; ok: boolean; error?: string }>;
