// 当季奇物信源注册表（与卡池信源的 registry.ts 并列）。
// 目前只有星布谷地：官方概率公示 JSON（L0），抽的是服饰套装 / 主题家具 / 奇兑外观。
import type { CurioSource } from './types.ts';
import { planetGachaSource } from '../sources/planet/gacha.ts';

export const CURIO_SOURCES: CurioSource[] = [
  planetGachaSource,
];
