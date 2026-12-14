// 当季奇物信源注册表（与卡池信源的 registry.ts 并列）。
// 现有两源，都是 L0（官方一手）：
//   · planet-gacha       星布谷地：官方概率公示 JSON，抽的是服饰套装 / 主题家具 / 奇兑外观；
//   · bili-dynamics-curios 白银之城：B 站官号正文「拾星入夜」，有限外观奖池（马匹 / 角色外观 / 名片 / 头衔 / 画框 / 道具）。
// 后者读本地 data/store.json 的 dynamics（与卡池的 bili-dynamics 同源），不发网络请求。
import type { CurioSource } from './types.ts';
import { planetGachaSource } from '../sources/planet/gacha.ts';
import { biliDynamicsCurioSource } from '../sources/bili/curios.ts';

export const CURIO_SOURCES: CurioSource[] = [
  planetGachaSource,
  biliDynamicsCurioSource,
];
