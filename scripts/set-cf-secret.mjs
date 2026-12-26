#!/usr/bin/env node
// 把仓库 .env 里的 BILIBILI_COOKIE 写入 Cloudflare Worker Secret（Worker: gamenewspull）。
//
// 用法：
//   node scripts/set-cf-secret.mjs            # 真正写入（PUT Worker Secrets API）
//   node scripts/set-cf-secret.mjs --dry-run  # 只校验配置，不发送请求
//   node scripts/set-cf-secret.mjs --help
//
// 凭证来源（按优先级）：
//   CLOUDFLARE_API_TOKEN：环境变量 → ~/.config/cloudflare/api-token
//   CLOUDFLARE_ACCOUNT_ID：环境变量 → ~/.config/cloudflare/account-id
//   BILIBILI_COOKIE：仓库 .env → 环境变量
//
// 安全：本脚本只打印状态与 secret 名，绝不打印 Cookie / token / account id 的值。
// 说明：Cookie 写进 Worker Secret 后，旧版签名流链接会因签名密钥变化而失效（属预期）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WORKER_NAME = 'gamenewspull';
const SECRET_NAME = 'BILIBILI_COOKIE';
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENV_FILE = path.join(REPO_ROOT, '.env');
const CF_CONFIG_DIR = path.join(os.homedir(), '.config', 'cloudflare');
const API_TIMEOUT_MS = 15000;
const DRY_RUN = process.argv.includes('--dry-run');
const HELP = process.argv.includes('--help') || process.argv.includes('-h');

function log(message) {
  console.log('[set-cf-secret] ' + message);
}

function fail(message) {
  console.error('[set-cf-secret] ✗ ' + message);
  process.exit(1);
}

function usage() {
  console.log([
    '用法: node scripts/set-cf-secret.mjs [--dry-run] [--help]',
    '',
    '  把仓库 .env 中的 BILIBILI_COOKIE 写入 Cloudflare Worker Secret：',
    '    PUT /client/v4/accounts/<ACCOUNT_ID>/workers/scripts/gamenewspull/secrets',
    '',
    '凭证：',
    '  CLOUDFLARE_API_TOKEN   环境变量，或 ~/.config/cloudflare/api-token（需 Workers Scripts:Edit 权限）',
    '  CLOUDFLARE_ACCOUNT_ID  环境变量，或 ~/.config/cloudflare/account-id',
    '',
    '选项：',
    '  --dry-run  只校验配置并打印计划，不发送任何请求',
    '  --help     显示本帮助',
    '',
    '脚本不会打印 Cookie / token / account id 的值。',
  ].join('\n'));
}

if (HELP) {
  usage();
  process.exit(0);
}

/** 极简 .env 解析：只取 KEY=VALUE；支持引号、export 前缀与行内注释。不依赖 dotenv。 */
function parseEnvFile(file) {
  const result = new Map();
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  } catch {
    return result;
  }
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    let key = trimmed.slice(0, eq).trim();
    if (key.startsWith('export ')) key = key.slice(7).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = trimmed.slice(eq + 1).trim();
    const quote = value[0];
    if (quote === '"' || quote === "'") {
      const end = value.indexOf(quote, 1);
      if (end > 0) value = value.slice(1, end);
    } else {
      const commentAt = value.search(/\s#/);
      if (commentAt >= 0) value = value.slice(0, commentAt);
      value = value.trim();
    }
    result.set(key, value);
  }
  return result;
}

/** 依次从环境变量、~/.config/cloudflare/<fileName> 读取凭证；只返回来源说明，不打印值。 */
function readCredential(envName, fileName) {
  const fromEnv = (process.env[envName] ?? '').trim();
  if (fromEnv.length > 0) return { value: fromEnv, source: '环境变量 ' + envName };
  const file = path.join(CF_CONFIG_DIR, fileName);
  try {
    const value = fs.readFileSync(file, 'utf8').trim();
    if (value.length > 0) return { value, source: '~/.config/cloudflare/' + fileName };
  } catch {
    // 文件不存在或不可读：按缺失处理
  }
  return null;
}

// 1) 读取 BILIBILI_COOKIE（.env 优先，其次环境变量；绝不打印值）
const fromFile = (parseEnvFile(ENV_FILE).get('BILIBILI_COOKIE') ?? '').trim();
const fromEnv = (process.env.BILIBILI_COOKIE ?? '').trim();
const cookie = fromFile.length > 0 ? fromFile : fromEnv;
const cookieSource = fromFile.length > 0 ? '.env' : '环境变量 BILIBILI_COOKIE';
if (cookie.length === 0) {
  fail('未找到 BILIBILI_COOKIE：请在仓库 .env 中写入 BILIBILI_COOKIE=...（或设置同名环境变量）。脚本不会打印其值。');
}
if (/[\r\n\0]/.test(cookie)) {
  fail('BILIBILI_COOKIE 含有换行/控制字符，请检查 .env 格式（值必须写在同一行；不要打印其内容）。');
}

// 2) 读取 Cloudflare 凭证
const tokenInfo = readCredential('CLOUDFLARE_API_TOKEN', 'api-token');
if (!tokenInfo) {
  fail('缺少 Cloudflare API token：设置环境变量 CLOUDFLARE_API_TOKEN，或写入 ~/.config/cloudflare/api-token（需 Workers Scripts:Edit 权限）。');
}
if (/\s/.test(tokenInfo.value)) {
  fail('Cloudflare API token 含空白字符，请检查 ' + tokenInfo.source + ' 的内容。');
}
const accountInfo = readCredential('CLOUDFLARE_ACCOUNT_ID', 'account-id');
if (!accountInfo) {
  fail('缺少 Cloudflare account id：设置环境变量 CLOUDFLARE_ACCOUNT_ID，或写入 ~/.config/cloudflare/account-id（可在 Cloudflare 控制台 URL 或 `npx wrangler whoami` 中查看）。');
}
if (!/^[0-9a-fA-F]{32}$/.test(accountInfo.value)) {
  fail('Cloudflare account id 格式不正确（应为 32 位十六进制）：检查 ' + accountInfo.source + '。');
}
const token = tokenInfo.value;
const accountId = accountInfo.value;

/** 错误信息脱敏：万一 API 错误文本回显了敏感值，也先替换掉再打印。 */
function sanitize(text) {
  let out = String(text);
  for (const secret of [cookie, token, accountId]) {
    if (secret && secret.length >= 4) out = out.split(secret).join('[redacted]');
  }
  return out;
}

// 3) 打印计划（只含状态与名称）
log('BILIBILI_COOKIE: 已读取（来源: ' + cookieSource + '；值不打印）');
if (!/(?:^|;\s*)SESSDATA=[^;\s]+/.test(cookie)) {
  log('提示: 未在 Cookie 中检测到 SESSDATA=...，登录态可能不可用（播放接口会自动降级为匿名请求）。');
}
log('CLOUDFLARE_API_TOKEN: 已读取（来源: ' + tokenInfo.source + '；值不打印）');
log('CLOUDFLARE_ACCOUNT_ID: 已读取（来源: ' + accountInfo.source + '；值不打印）');
log('目标 Worker Secret: ' + WORKER_NAME + ' / ' + SECRET_NAME + '（type=secret_text）');

if (DRY_RUN) {
  log('✓ dry-run 校验通过：配置齐全，未发送任何请求');
  process.exit(0);
}

// 4) 调用 Cloudflare API 写入 Worker Secret
const endpoint =
  'https://api.cloudflare.com/client/v4/accounts/' +
  encodeURIComponent(accountId) +
  '/workers/scripts/' +
  encodeURIComponent(WORKER_NAME) +
  '/secrets';

log('正在写入 Worker Secret ...');
let response;
try {
  response = await fetch(endpoint, {
    method: 'PUT',
    headers: {
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ name: SECRET_NAME, text: cookie, type: 'secret_text' }),
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  });
} catch (error) {
  fail('请求 Cloudflare API 失败: ' + sanitize(error && error.message ? error.message : error));
}

const rawText = await response.text();
let payload = null;
try {
  payload = JSON.parse(rawText);
} catch {
  // 非 JSON 响应：只报状态码
}
const succeeded = response.ok && (!payload || payload.success !== false);
if (!succeeded) {
  let detail = '';
  if (payload && Array.isArray(payload.errors)) {
    detail = payload.errors
      .map((item) => [item && item.code, item && item.message].filter(Boolean).join(' '))
      .join('; ');
  }
  let hint = '';
  if (response.status === 401 || response.status === 403) hint = '（token 无效/过期，或缺少 Workers Scripts:Edit 权限）';
  if (response.status === 404) hint = '（account id 或 Worker 名有误，或 Worker 尚未部署）';
  fail(
    '写入失败: HTTP ' +
      response.status +
      (detail ? ' — ' + sanitize(detail).slice(0, 300) : '') +
      hint,
  );
}

log('✓ 已写入 Worker Secret: ' + WORKER_NAME + ' / ' + SECRET_NAME + '（type=secret_text）');
log('提示: 无需重新部署即可生效；Cookie 更新后旧的 /api/bili/stream 签名链接会失效（属预期）。');
