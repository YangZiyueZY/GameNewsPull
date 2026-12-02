// 调度时钟审计：把「GitHub 实际注册的 cron」与「真实触发时刻」记进 health，
// 让「时区写错 / 调度被推迟」这类问题在数据里留痕，而不是靠人盯 Actions 页面。
//
// 背景（2026-12 事故）：工作流 cron 写的是 UTC 01:30（= 北京 09:30），但实际每天在北京 17:00 左右才触发，
// 整体偏 8 小时——正好是「把北京时间当 UTC 写」的偏移量。GitHub 的 schedule 只认 UTC，且官方文档
// 明确说 schedule 会被整点高负载推迟，所以这里只做「记录 + 报警」，不猜、不改调度。

const CST_OFFSET_MS = 8 * 3_600_000;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function cstIso(ms: number): string {
  return new Date(ms + CST_OFFSET_MS).toISOString().slice(0, 19) + '+08:00';
}

/**
 * 从 cron 推出「今天该触发的 UTC 时刻」（只处理 M H * * * 这类固定钟点的每日/每周任务）。
 * 复杂写法（含通配、列表、步长）一律返回 null——不猜。
 */
export function expectedSlotUtc(schedule: string | null | undefined, nowMs: number): { at: number; hhmm: string } | null {
  const fields = String(schedule ?? '').trim().split(/\s+/);
  if (fields.length !== 5) return null;
  const [minute, hour] = fields;
  if (!/^\d{1,2}$/.test(minute) || !/^\d{1,2}$/.test(hour)) return null;
  const mi = Number(minute);
  const h = Number(hour);
  if (mi > 59 || h > 23) return null;
  const dayStart = Date.UTC(
    new Date(nowMs).getUTCFullYear(),
    new Date(nowMs).getUTCMonth(),
    new Date(nowMs).getUTCDate(),
  );
  let at = dayStart + h * 3_600_000 + mi * 60_000;
  if (at > nowMs) at -= 86_400_000; // 今天还没到点 → 取昨天那次
  return { at, hhmm: pad2(h) + ':' + pad2(mi) };
}

export interface TriggerAudit {
  /** 触发来源（schedule / workflow_dispatch …） */
  event: string | null;
  /** GitHub 实际注册的 cron（来自 github.event.schedule）——排查时区问题时最关键的一行 */
  schedule: string | null;
  at_utc: string;
  at_cst: string;
  /** 按 cron 推算的应触发时刻（UTC）；cron 太复杂时为 null */
  expected_utc: string | null;
  /** 实际触发 - 应触发（分钟）。正值＝比排期晚；中文口径：正数代表「晚了」 */
  offset_minutes: number | null;
}

/** 收集一次运行的调度审计（只读环境变量，不发网络请求） */
export function auditTrigger(env: Record<string, string | undefined>, nowMs: number): TriggerAudit | null {
  const event = (env.TRIGGER_EVENT ?? '').trim() || null;
  const schedule = (env.TRIGGER_SCHEDULE ?? '').trim() || null;
  if (!event && !schedule) return null; // 本地跑：没有 CI 上下文，不写空审计
  const expected = expectedSlotUtc(schedule, nowMs);
  return {
    event,
    schedule,
    at_utc: new Date(nowMs).toISOString().slice(0, 19) + 'Z',
    at_cst: cstIso(nowMs),
    expected_utc: expected ? new Date(expected.at).toISOString().slice(0, 19) + 'Z' : null,
    offset_minutes: expected ? Math.round((nowMs - expected.at) / 60_000) : null,
  };
}

/** 偏移超过这个分钟数就在 health / 日志里报警（官方允许整点高负载推迟，但不会差几小时） */
export const TRIGGER_DRIFT_WARN_MINUTES = 90;

/** 审计 → 一行人类可读的日志 */
export function describeTrigger(audit: TriggerAudit | null): string {
  if (!audit) return '调度审计：无 CI 上下文，跳过';
  const parts = [
    'event=' + (audit.event ?? '?'),
    'cron=' + (audit.schedule ?? '?'),
    'at=' + audit.at_cst + '（' + audit.at_utc + '）',
  ];
  if (audit.expected_utc && audit.offset_minutes !== null) {
    parts.push('应触发=' + audit.expected_utc, '偏移=' + audit.offset_minutes + ' 分钟');
  }
  return '调度审计：' + parts.join('，');
}
