// 2026-12-23 限定卡池角色纠错回归：原神 7.3 新时间写法 / 星铁 4.8 多角色+光锥+联动池 / 鸣潮 4.0 联动唤取 / 蔚蓝档案官网招募。
// 文本均为 B 站官方账号真实动态正文（从 data/store.json 对应 id 取出原样嵌入），官网数据见 data/fixtures/sources/bluearchive-site-news.json。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseGenshinText, parseHsrText, parseKuroDynamicText } from '../apps/crawler/src/sources/bili/pools.ts';
import { classifyAkashaPool } from '../apps/crawler/src/sources/akasha/calendar.ts';
import { parseBaSiteNews } from '../apps/crawler/src/sources/bluearchive/site.ts';
import { SOURCE_ADAPTERS } from '../apps/crawler/src/sources/registry.ts';
import { UP_LIMITS } from '../apps/crawler/src/pools/resolver.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const G_NOW = '2026-12-15T10:00:00.000Z';

const GENSHIN_73_TEXT = "#原神# #安娜丝塔夏# #达妮卡# \n\n旅行者好呀~\n本期活动祈愿时间为2026/12/16 7.3版本更新后 ~ 2027/01/05 17:59。\n限定5星角色「霜冕昭苏·安娜丝塔夏(冰)」「冬宫侍影·达妮卡(雷)」，限定5星武器「银昼」「春潮」等的祈愿获取概率将大幅提升！";
const HSR_48_TEXT = "#崩坏星穹铁道# #来自胶卷的旅客# #星穹铁道绝区零联动# 4.8版本活动跃迁（其一） \n\n亲爱的开拓者：\n\n《绝区零》联动限定5星角色「艾莲（毁灭•冰）」「耀嘉音（同谐•量子）」与限定5星光锥「雨天请勿排班（毁灭）」「闪亮如她（同谐）」跃迁成功概率限时提升，4星角色「娜塔莎（丰饶•物理）」「佩拉（虚无•冰）」「寒鸦（同谐•物理）」与4星光锥「别让世界静下来（智识）」「决心如汗珠般闪耀（虚无）」「两个人的演唱会（存护）」跃迁成功概率限时提升，跃迁时间为 2026/12/23 4.8版本更新后 - 2027/02/01 03:59。\n\n限定5星角色「知更鸟•晴歌（记忆•风）」与限定5星光锥「你将起身歌唱（记忆）」将会返场，跃迁时间为 2026/12/23 4.8版本更新后 - 2027/01/13 11:59。\n\n※4.8版本活动跃迁第一期、第二期中，跃迁成功概率限时提升的4星角色、4星光锥不会更替。\n※详情可前往游戏内公告及跃迁系统查看。";
const WUWA_LUCY_TEXT = "#鸣潮# #鸣潮4.0版本# #鸣潮边缘行者联动# \n[梦 行于月畔]角色联动唤取 \n活动期间，5星角色「露西」，4星角色「炽霞」、「莫特斐」、「灯灯」唤取概率限时提升！\n\n✦活动时间✦\n4.0版本更新后 ~ 2027年2月1日11:59（服务器时间）\n\n✦开放条件✦\n- 联觉等级达到5级。\n- 或在潮汐任务「嘤鸣初相召」中完成实战检测。\n- 或通过【潮汐任务快速体验】功能，跟随指引到达对应潮汐任务节点。\n\n✦唤取说明✦\n- [梦 行于月畔]归属于【边缘幻梦】主题的【角色联动唤取】。漂泊者可使用限时道具「捕梦波纹」进行唤取，至多10次唤取必获得至少1个4星或以上内容（内容包括角色和武器）。\n- 归属于【角色联动唤取】的活动，若属于相同联动主题则共享5星保底机制。漂泊者未获得5星角色的保底计数，仅会在相同联动主题下的【角色联动唤取】活动中合并计算，并在获得5星角色后重新计数。\n- 漂泊者通过相同联动主题的【角色联动唤取】以及【武器联动唤取】获得4星、5星内容时，将不会获得「余波珊瑚」，而是获得联动限时兑换道具「幻梦珊瑚」，获取规则与现有的唤取活动存在一定区别，规则详情还请查阅游戏内唤取界面【唤取详情】。\n- 活动期间UP角色「露西」仅可在[梦 行于月畔]角色联动唤取中获得，活动结束后暂无获取途径。且UP角色「露西」的「回音频段」不会上架【海市兑换】商店，「露西」的「回音频段」可通过开启道具「边缘幻梦・回音频段」获得。\n- 活动期间于【边缘幻梦】主题的【角色联动唤取】、【武器联动唤取】中进行唤取，并累计一定唤取次数后，即可在联动活动[圆梦调音]中获得对应奖励，详情可查看[圆梦调音]活动公告。\n※联动唤取活动配套开放的【幻梦珊瑚商店】将继承漂泊者在3.4版本中的兑换进度，还请注意。\n※本次联动唤取活动结束后，5星角色「露西」将不再返场。\n※本次联动返场结束后，漂泊者所持有的「捕梦波纹」、「铭影波纹」、「幻梦珊瑚」将会按照1:10000的比例转换为贝币，还请漂泊者注意活动时间，及时使用。\n——————————————————\n《鸣潮：永明的烬焰》全新年度篇章12月22日正式开启！\n下载游戏：https://www.biligame.com/detail/?id=108820";
const WUWA_REBECCA_TEXT = "#鸣潮# #鸣潮4.0版本# #鸣潮边缘行者联动# \n[怒 烬中重燃]角色联动唤取 \n活动期间，5星角色「丽贝卡」，4星角色「炽霞」、「莫特斐」、「灯灯」唤取概率限时提升！\n\n✦活动时间✦\n4.0版本更新后 ~ 2027年2月1日11:59（服务器时间）\n\n✦开放条件✦\n- 联觉等级达到5级。\n- 或在潮汐任务「嘤鸣初相召」中完成实战检测。\n- 或通过【潮汐任务快速体验】功能，跟随指引到达对应潮汐任务节点。\n\n✦唤取说明✦\n- [怒 烬中重燃]归属于【边缘幻梦】主题的【角色联动唤取】。漂泊者可使用限时道具「捕梦波纹」进行唤取，至多10次唤取必获得至少1个4星或以上内容（内容包括角色和武器）。\n- 归属于【角色联动唤取】的活动，若属于相同联动主题则共享5星保底机制。漂泊者未获得5星角色的保底计数，仅会在相同联动主题下的【角色联动唤取】活动中合并计算，并在获得5星角色后重新计数。\n- 漂泊者通过相同联动主题的【角色联动唤取】以及【武器联动唤取】获得4星、5星内容时，将不会获得「余波珊瑚」，而是获得联动限时兑换道具「幻梦珊瑚」，获取规则与现有的唤取活动存在一定区别，规则详情还请查阅游戏内唤取界面【唤取详情】。\n- 活动期间UP角色「丽贝卡」仅可在[怒 烬中重燃]角色联动唤取中获得，活动结束后暂无获取途径。且UP角色「丽贝卡」的「回音频段」不会上架【海市兑换】商店，「丽贝卡」的「回音频段」可通过开启道具「边缘幻梦・回音频段」获得。\n- 活动期间于【边缘幻梦】主题的【角色联动唤取】、【武器联动唤取】中进行唤取，并累计一定唤取次数后，即可在联动活动[圆梦调音]中获得对应奖励，详情可查看[圆梦调音]活动公告。\n※联动唤取活动配套开放的【幻梦珊瑚商店】将继承漂泊者在3.4版本中的兑换进度，还请注意。\n※本次联动唤取活动结束后，5星角色「丽贝卡」将不再返场。\n※本次联动返场结束后，漂泊者所持有的「捕梦波纹」、「铭影波纹」、「幻梦珊瑚」将会按照1:10000的比例转换为贝币，还请漂泊者注意活动时间，及时使用。\n——————————————————\n《鸣潮：永明的烬焰》全新年度篇章12月22日正式开启！\n下载游戏：https://www.biligame.com/detail/?id=108820";

test('原神 7.3：「2026/12/16 7.3版本更新后 ~ 2027/01/05 17:59」新时间写法要能解析（旧正则整池无时间被丢）', () => {
  const pools = parseGenshinText(GENSHIN_73_TEXT, { id: 'gs73', gameKey: 'genshin', publishedAt: G_NOW });
  const charPools = pools.filter((x) => x.pool_type === 'limited_character');
  assert.equal(charPools.length, 1);
  const p = charPools[0];
  assert.equal(p.pool_type, 'limited_character');
  assert.deepEqual(p.characters, ['安娜丝塔夏', '达妮卡']);
  assert.equal(p.version, '7.3');
  assert.equal(p.start_at, null, '起点只写「版本更新后」没有钟点 → 不编造，start_at=null');
  assert.equal(p.end_at, '2027-01-05T17:59:00+08:00');
  assert.match(String(p.note), /版本更新后/);
  assert.ok(p.start_at || p.end_at, '至少有一个时间才不会被 visiblePools 丢弃');
});

test('星铁 4.8 活动跃迁（其一）：联动池「艾莲+耀嘉音」与返场「知更鸟•晴歌」分组、时间、光锥排除', () => {
  const pools = parseHsrText(HSR_48_TEXT, { id: 'hsr48', gameKey: 'hsr', publishedAt: '2026-12-22T06:00:00.000Z' });
  assert.equal(pools.length, 2);
  const collab = pools.find((p) => (p.characters || []).includes('艾莲'))!;
  assert.ok(collab, '应解析出联动角色池');
  assert.deepEqual(collab.characters, ['艾莲', '耀嘉音'], '一个「限定5星角色」后连跟两个「」都要抓到');
  assert.ok(!collab.characters!.includes('雨天请勿排班') && !collab.characters!.includes('闪亮如她'), '光锥名不能当角色');
  assert.equal(collab.end_at, '2027-02-01T03:59:00+08:00', '窗口止于下一个跃迁锚点，不能错用返场池的 01-13');
  const rerun = pools.find((p) => (p.characters || []).includes('知更鸟•晴歌'))!;
  assert.ok(rerun);
  assert.deepEqual(rerun.characters, ['知更鸟•晴歌'], '「你将起身歌唱」是光锥不是角色');
  assert.equal(rerun.end_at, '2027-01-13T11:59:00+08:00');
});

test('akasha 星铁标题：光锥名不再冒充角色；绝区零两角色标题不受影响', () => {
  const collab = classifyAkashaPool('hsr', '活动跃迁：艾莲、耀嘉音、雨天请勿排班、闪亮如她')!;
  assert.deepEqual(collab.characters, ['艾莲', '耀嘉音']);
  assert.equal(collab.pool_name, '雨天请勿排班、闪亮如她');
  const rerun = classifyAkashaPool('hsr', '活动跃迁：知更鸟•晴歌、你将起身歌唱')!;
  assert.deepEqual(rerun.characters, ['知更鸟•晴歌']);
  assert.equal(rerun.pool_name, '你将起身歌唱');
  const zzz = classifyAkashaPool('zzz', '代理人调频：赛维里安、诺姆')!;
  assert.deepEqual(zzz.characters, ['赛维里安', '诺姆'], '绝区零标题是 2 个角色，不能被星铁的「前后各半」规则误切');
});

test('鸣潮 4.0 联动唤取：「角色联动唤取」后缀要解析出 露西 / 丽贝卡 两个池', () => {
  const lucy = parseKuroDynamicText(WUWA_LUCY_TEXT, { id: 'wu-lucy', gameKey: 'wutheringwaves', publishedAt: '2026-12-21T03:20:00.000Z' });
  assert.equal(lucy.length, 1);
  assert.equal(lucy[0].pool_name, '梦 行于月畔');
  assert.deepEqual(lucy[0].characters, ['露西']);
  assert.equal(lucy[0].end_at, '2027-02-01T11:59:00+08:00');
  const rebecca = parseKuroDynamicText(WUWA_REBECCA_TEXT, { id: 'wu-rebecca', gameKey: 'wutheringwaves', publishedAt: '2026-12-21T03:30:00.000Z' });
  assert.equal(rebecca.length, 1);
  assert.equal(rebecca[0].pool_name, '怒 烬中重燃');
  assert.deepEqual(rebecca[0].characters, ['丽贝卡']);
});

test('蔚蓝档案官网招募预告：12-17 四个限时池（玲纱/铃美/皋月/千明）都能解析，且已注册为 L0 信源', () => {
  const fixture = JSON.parse(fs.readFileSync(resolve(ROOT, 'data/fixtures/sources/bluearchive-site-news.json'), 'utf8'));
  const pools = parseBaSiteNews(fixture.data);
  assert.equal(pools.length, 4);
  const byPool = new Map(pools.map((p) => [p.pool_name, p]));
  assert.deepEqual(byPool.get('正义的伙伴啊，我追随着你')!.characters, ['玲纱']);
  assert.equal(byPool.get('正义的伙伴啊，我追随着你')!.pool_type, 'limited_character');
  assert.deepEqual(byPool.get('活力的天使啊，你激励了我')!.characters, ['铃美']);
  assert.deepEqual(byPool.get('京极皋月绝不放弃')!.characters, ['皋月']);
  assert.equal(byPool.get('京极皋月绝不放弃')!.pool_type, 'rerun_character');
  assert.deepEqual(byPool.get('元宫千明决不错过')!.characters, ['千明']);
  for (const p of pools) {
    assert.equal(p.start_at, '2026-12-17T14:00:00+08:00');
    assert.equal(p.end_at, '2026-12-31T13:59:00+08:00');
  }
  assert.ok(SOURCE_ADAPTERS.some((a) => a.id === 'bluearchive-site' && a.tier === 'L0'), '必须在 sources/registry.ts 注册');
});

test('碧蓝航线活动建造池 3 艘 UP 不再被人数上限丢弃（UP_LIMITS.azurlane ≥ 3）', () => {
  assert.ok(UP_LIMITS.azurlane >= 3, '活动建造池常见 3 艘概率提升：Normandie / GeorgesLeygues / Cassard');
});
