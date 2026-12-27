# B 站视频解析 / 流代理 Worker（`/api/bili/*`）

站点（Cloudflare Worker `gamenewspull`）内置的 B 站视频播放后端：用站点所有者的 B 站账号 Cookie 调 B 站接口拿 MP4 直链，再经同源 `/api/bili/stream` 代理转发（支持 Range），供前端把 `iframe player.bilibili.com` 换成 `<video>`。任何失败前端回退 iframe 即可，不影响站点其它功能。

- 入口：`apps/worker/src/index.ts`（薄入口：`default { fetch }` + 函数导出）
- 核心实现：`apps/worker/src/bili.ts`（常量、类型、`handleRequest` / `buildStreamPath`）
- 路由：`wrangler.jsonc` 的 `assets.run_worker_first = ["/api/bili/*"]`；`/api/v1/*`、`/feed.json`、`/img/*` 等仍由静态资源直接服务（`_headers` 规则不变）
- 离线测试：`tests/worker-bili.test.ts`（mock fetch + 固定时间，不联网）
- 写入 Secret：`scripts/set-cf-secret.mjs`

> 入口模块约束：模块 Worker 的入口模块里每个导出都会被 workerd 当作 entrypoint（必须是函数或 ExportedHandler）。因此 `apps/worker/src/index.ts` 只导出 `default` 和函数，常量/类型放 `bili.ts`；否则 `wrangler dev` 与线上启动会报 `Incorrect type for map entry`。

## 接口

### `GET /api/bili/play?bvid=BV...`

校验 `bvid`（`/^BV[0-9A-Za-z]{10}$/`），用 `BILIBILI_COOKIE` 调 B 站 `view` + `playurl`（配置了 `BILI_RELAY_URL`/`BILI_RELAY_SECRET` 时经 relay，失败回退直连），返回本站同源签名流链接。仅支持 GET（同源调用，该 JSON 响应不带 CORS 头）；响应 `Cache-Control: no-store`。

成功 `200`：

```json
{
  "ok": true,
  "bvid": "BV1xx411c7mD",
  "cid": 223344,
  "aid": 112233,
  "title": "视频标题",
  "duration": 159,
  "quality": 64,
  "format": "mp4720",
  "stream": "/api/bili/stream?u=...&bk=...&exp=1790007200&sig=<64位hex>",
  "expires_at": "2026-12-27T02:00:00.000Z"
}
```

- `quality`：B 站清晰度码（64 = 720P；Cookie 缺失/失效降级为匿名时可能更低）；`format`：B 站格式串（如 `mp4720`）。
- `stream`：本站同源相对路径，2 小时有效（`STREAM_TTL_SECONDS = 7200`）。`bk` 为逗号分隔的 base64url 备用地址。链接可能较长（实测约 3KB，B 站 CDN 签名参数本身很长）。
- `expires_at`：过期时间（ISO 8601 UTC），对应签名里的 `exp`（Unix 秒）。
- 响应与错误信息永远不含 Cookie。

失败：HTTP 4xx / 502，body 统一为 `{"ok":false,"error":{"code":"...","message":"..."}}`。

| HTTP | error.code | 含义 / 处理 |
| --- | --- | --- |
| 400 | `invalid_bvid` | `bvid` 缺失或格式不对 |
| 405 | `method_not_allowed` | 只接受 GET |
| 404 | `video_not_found` | 视频不存在/不可见（-404、62002、62004、62012） |
| 502 | `bili_cookie_invalid` | B 站返回 -101/-352（登录态不可用），匿名重试也失败；更新 Cookie Secret |
| 502 | `bili_risk_control` | B 站返回 -412 风控，稍后再试 |
| 502 | `bili_no_stream` | `playurl` 未返回可用的 https durl |
| 502 | `bili_upstream_failed` | 连不上 B 站接口或超时 |
| 502 | `bili_view_failed` / `bili_playurl_failed` | B 站返回其它业务错误码（message 里带 B 站 code） |

实现要点（`apps/worker/src/bili.ts`）：

1. `view`：`GET https://api.bilibili.com/x/web-interface/view?bvid=...`，带 Chrome UA、`Referer: https://www.bilibili.com/`、Cookie；非网络失败会去掉 Cookie 再试一次。取 `data.cid / aid / title / duration`。
2. `playurl`：`GET https://api.bilibili.com/x/player/playurl?bvid=&cid=&qn=64&fnval=1&fnver=0&fourk=1`（带 Cookie 时返回 MP4 720P）。若无 durl，或返回登录/风控类错误码（-101、-352、-412 等）或 HTTP 异常，自动去掉 Cookie 再试一次（匿名可能只有低清流）。
3. 从 `data.durl[0]` 取 https 主地址 `url`（不可用则把第一个 https 备用地址提升为主地址）与 `backup_url[]`。
4. 用 `buildStreamPath()` 生成 `stream`：`exp = floor(now / 1000) + 7200`，HMAC 签名见下。
5. 每次 B 站接口请求超时 `API_TIMEOUT_MS = 8000`（`AbortSignal.timeout`）。

请求数：带 Cookie 正常路径 2 个 B 站请求（view + playurl）；Cookie 回退匿名最多 4 个（view×2、playurl×2）。

### `GET` / `HEAD` / `OPTIONS /api/bili/stream`

查询参数（均由 `/api/bili/play` 生成）：

| 参数 | 说明 |
| --- | --- |
| `u` | 主播放地址（https URL 的 base64url） |
| `bk` | 可选，备用地址（base64url 列表，逗号分隔），按顺序重试 |
| `exp` | 过期时间（Unix 秒） |
| `sig` | HMAC-SHA256 十六进制签名（64 位小写 hex） |

签名算法：

- 密钥：HMAC-SHA256 的 key = `SHA-256("bili-stream|" + (BILIBILI_COOKIE || "anon"))` 的原始字节；Cookie 本身不进链接。
- 规范串（换行分隔）：`bili-stream-v1\n<exp>\n<u 解码后的 URL>\n<备用 URL 1>\n<备用 URL 2>...`。
- 校验顺序：参数完整且可解码 → 验签（常量时间比较）→ 未过期 → `u`/`bk` 全是无凭证的 https 地址。任一失败返回 `403` 且不请求上游：`bad_link` / `bad_signature` / `link_expired` / `bad_upstream`；错误响应 `Cache-Control: no-store` 且带 CORS。
- 更换 `BILIBILI_COOKIE` 后密钥变化，之前签发的 stream 链接立即失效（属预期）。

转发行为：

- 依次尝试 `u`、`bk` 中各地址；每个请求带 Chrome UA、`Referer: https://www.bilibili.com/`、浏览器发来的 `Range` 头，不携带 Cookie。
- 上游返回 `200` / `206` 视为成功；网络异常、超时或其它状态（如 CDN 403 错误页）继续试下一个；全部失败返回 `502` `upstream_failed`（不透传上游错误页）。
- 透传状态码 `206`/`200` 与 `Content-Type`、`Content-Length`、`Content-Range`、`Accept-Ranges`（上游有才透传），并附加 `Cache-Control: public, max-age=3600`、`Access-Control-Allow-Origin: *`、`X-Content-Type-Options: nosniff`。
- `HEAD` 转发为上游 `HEAD`（只回响应头）；`OPTIONS` 直接 `204`（`Access-Control-Allow-Methods: GET, HEAD, OPTIONS`、`Access-Control-Allow-Headers: Range, Content-Type`、`Access-Control-Expose-Headers: Content-Length, Content-Range, Accept-Ranges, Content-Type`、`Access-Control-Max-Age: 86400`）；其它方法 `405`。
- 取流等响应头超时 `STREAM_CONNECT_TIMEOUT_MS = 15000`；拿到响应头即清除计时器，不打断长视频流。浏览器 `<video>` 会自动发 Range 请求，无需前端手动处理。

### 路由与兜底

- `wrangler.jsonc` 的 `assets.run_worker_first = ["/api/bili/*"]`：只有 `/api/bili/*` 进入 Worker；`/api/v1/*`、`/feed.json`、`/img/*` 等仍由静态资源直接服务（`_headers` 的 CORS/缓存规则照旧）。
- 直接命中 Worker 的非 `/api/bili/*` 路径（如 `wrangler dev` 本地预览）：`env.ASSETS.fetch(request)` 兜底；没有 `ASSETS` 时返回纯文本 404。
- 未知的 `/api/bili/*` 路径返回 `404` JSON `{"ok":false,"error":{"code":"not_found",...}}`，不转发给静态资源。

## 环境变量与绑定

| 名称 | 类型 | 说明 |
| --- | --- | --- |
| `BILIBILI_COOKIE` | Secret（推荐） | B 站账号完整 Cookie 字符串（至少含 `SESSDATA`）。缺失或失效时自动匿名重试（可能低清或失败），前端回退 iframe。**绝不提交仓库、不进日志/响应**。 |
| `BILI_RELAY_URL` | Secret / Var（可选） | B 站 API 中转根地址（relay 需实现 `GET /api/relay`，HMAC 签名见下）。Cloudflare Worker 出口直连 `api.bilibili.com` 可能返回 412 风控时配置；不配置则直连，直连 412 时 `/api/bili/play` 返回 502，前端自动回退 iframe。**不要写进仓库**，用 Worker Secret 配置。 |
| `BILI_RELAY_SECRET` | Secret（可选） | 与 relay 共享的 HMAC 密钥（普通字符串）；与 `BILI_RELAY_URL` 同时配置才走中转。中转失败（网络 / 非 2xx）自动回退直连一次。 |
| `ASSETS` | Assets 绑定（`wrangler.jsonc` 已配置） | 指向 `./docs` 静态资源，供兜底路由使用。 |

## 本地开发

```bash
npx wrangler dev              # 本地起 Worker + 静态资源（默认 http://127.0.0.1:8787）
npx tsx --test tests/worker-bili.test.ts   # 离线回归（mock fetch，不联网）
```

- 本地 Cookie：wrangler 4.177 会自动读取根目录 `.env` 作为本地 secret（启动日志 `Using secrets defined in .env`）；也可用 `.dev.vars`（已在 `.gitignore`，写 `BILIBILI_COOKIE=...`）。两者都不要提交；`.env` 同时被 crawler 使用。
- 手工验证：`curl "http://127.0.0.1:8787/api/bili/play?bvid=BV..."` 拿 `stream`，再 `curl -H "Range: bytes=0-1023" "http://127.0.0.1:8787/api/bili/stream?..."`；同时确认 `curl -I http://127.0.0.1:8787/api/v1/index.json` 仍是带 `_headers` CORS/缓存的 200（静态路由未被改动）。
- 本地 `wrangler dev` 会把 `.env` 的 `BILIBILI_COOKIE` 以 `(hidden)` 显示在绑定列表里，不会打印值。

## 部署

- 自动：推送到 `main` 后 Cloudflare Workers Builds 按项目设置构建并部署（构建命令 `npm run build`，部署命令 `npx wrangler deploy`；入口与静态目录由 `wrangler.jsonc` 决定）。
- 手动：`npm run build && npx wrangler deploy`（等价 `npm run deploy:cf`）；需先 `npx wrangler login` 或设置 `CLOUDFLARE_API_TOKEN`。
- 发布前预检：`npx wrangler deploy --dry-run --outdir /tmp/wrangler-dry`（只编译打包并校验配置，不上传、不污染仓库）。
- 首次上线顺序：先部署带 `main` 的 Worker（`/api/bili/*` 路由生效），再写 `BILIBILI_COOKIE` Secret；Secret 未写入时接口会匿名重试（可能低清或失败），不会 500。`/api/v1/*` 等静态接口不受影响。

## B 站 API 中转（可选）

Cloudflare Worker 出口直连 `api.bilibili.com` 可能被 B 站判为风险请求（HTTP 412）。此时可配置一个 B 站 API 中转（例如部署在 EdgeOne Makers 的 Node 云函数，使用下面的 HMAC 签名协议）：

- 请求：`GET <BILI_RELAY_URL>/api/relay`，头 `x-bili-target`（目标 https 地址，仅 B 站域名）、`x-bili-ts`（毫秒时间戳）、`x-bili-sig`（`hex(HMAC-SHA256(BILI_RELAY_SECRET, ts + "\n" + target))`）、`x-bili-ua`、`x-bili-referer`、`x-bili-cookie` 等；relay 只转发白名单主机并原样返回上游状态/响应体。
- Worker 端：只要同时配置 `BILI_RELAY_URL` 与 `BILI_RELAY_SECRET`，`view` / `playurl` 就优先走 relay；relay 不可用或返回非 2xx 时回退直连一次。视频流代理（`/api/bili/stream`）仍由 Worker 直连 B 站 CDN（CDN 不要求中转）。
- 配置方式：Cloudflare 控制台 → Workers & Pages → `gamenewspull` → Settings → Variables and Secrets，分别添加 `BILI_RELAY_URL` 与 `BILI_RELAY_SECRET`（Secret）；或用 `npx wrangler secret put` / Cloudflare API 写入。**这两个值不写进仓库**。

## 设置 / 轮换 Secret


三种方式任选其一（推荐第 1 种，可先 `--dry-run`）：

1. 脚本（读仓库 `.env` 的 `BILIBILI_COOKIE`，调 Cloudflare API，不打印值）：

   ```bash
   node scripts/set-cf-secret.mjs --dry-run   # 只校验配置（.env / token / account id），不发请求
   node scripts/set-cf-secret.mjs             # PUT /client/v4/accounts/<ACCOUNT_ID>/workers/scripts/gamenewspull/secrets
   ```

   - 凭证：`CLOUDFLARE_API_TOKEN`（环境变量，回退 `~/.config/cloudflare/api-token`；需 Workers Scripts:Edit 权限）；`CLOUDFLARE_ACCOUNT_ID`（环境变量，回退 `~/.config/cloudflare/account-id`；32 位十六进制，可在 Cloudflare 控制台 URL 或 `npx wrangler whoami` 中查看）。
   - `BILIBILI_COOKIE` 优先取仓库 `.env`，没有则取同名环境变量；body 为 `{"name":"BILIBILI_COOKIE","text":"...","type":"secret_text"}`。
   - 输出只有状态与 secret 名；API 错误信息会先做脱敏（Cookie/token/account id 替换为 `[redacted]`）。
2. wrangler CLI：`npx wrangler secret put BILIBILI_COOKIE`（交互粘贴 Cookie；需登录态或 `CLOUDFLARE_API_TOKEN`）。
3. Cloudflare 控制台：Workers & Pages → `gamenewspull` → Settings → Variables and Secrets → 添加 Secret：名称 `BILIBILI_COOKIE`、值粘贴完整 Cookie → 保存并按提示部署。

轮换 / 更新 Cookie：

- 更新 Secret 后 `/api/bili/play` 立即使用新值；旧 stream 链接因签名密钥变化而失效（前端重新调 play 即可）。
- 更新前可在本地跑 `npm run doctor:bili` 验证 `.env` 里的 Cookie 是否有效，再跑脚本写入。
- 不要把 Cookie 写进 `wrangler.jsonc` 的 `vars`（明文配置会进仓库）；只写 Secret。

## 安全说明

- **Cookie 只在 Worker 端**：仅用于 `view` / `playurl` 两个 B 站 API 请求的 `Cookie` 头；不出现在 stream 链接、JSON 响应、错误 message 或日志里（Worker 内无 console 日志，异常折叠为通用错误）。测试断言响应文本与取流请求头均不含 Cookie。
- **stream 链接短时签名**：HMAC-SHA256，key 由 Cookie 派生（链接里不含 Cookie 原文）；2 小时过期；签名覆盖主/备地址与过期时间，常量时间比较；只允许无凭证的 https 上游。没有合法签名无法让 Worker 代为请求任意地址（不是开放代理）。
- **取流请求不带 Cookie**：CDN 只要求 UA + Referer，因此视频字节缓存（`Cache-Control: public, max-age=3600`）与账号无关；play JSON 与所有错误响应 `no-store`。
- **不记录敏感信息**：无 console 日志；`wrangler.jsonc` 的 `observability` 开启 `redact_query_string`，请求 URL 的查询串（含签名 stream 链接参数）不进入观测日志。`/api/bili/play` 响应不带 CORS 头（避免被其它站点跨域滥用取流）；`/api/bili/stream` 为 `<video>` 带 `Access-Control-Allow-Origin: *`，其访问由短时签名限制。
- **最小透传**：上游响应只透传白名单头（`Content-Type`、`Content-Length`、`Content-Range`、`Accept-Ranges`），其余丢弃；上游非 200/206 不直接透传给浏览器。
- **已知边界**：`/api/bili/play` 是公开同源接口，任何访问者都能用站点账号 Cookie 取任意公开视频的 720P 链接（2 小时有效）。若担心 B 站风控/额度，可在 Cloudflare 侧对 `/api/bili/play` 加 Rate Limiting / WAF 规则，或在 Worker 内加站点级限流（当前未实现）。
- Cookie 是账号敏感凭证：只写 Secret，不进仓库、不进 PR、不贴聊天/日志；`.env` 与 `.dev.vars` 已在 `.gitignore`。若怀疑泄露，先在 B 站退出登录使 Cookie 失效，再更新 Secret。

## 前端接入约定（供 `GameCard.vue` 等）

1. 从媒体条目 `url` 提取 bvid（正则 `/BV[0-9A-Za-z]{10}/`，例：`https://www.bilibili.com/video/BV1xx411c7mD`）。非 B 站链接或提取不到 bvid 时继续用现有 iframe。
2. 用户点播放时调 `fetch("./api/bili/play?bvid=" + encodeURIComponent(bvid))`（同源相对路径，勿写死域名），建议加 6–8 秒超时（`AbortController`）：Worker 最坏情况会等 B 站接口超时重试（每次 8 秒）。
3. 成功（HTTP 200 且 `body.ok === true`）：渲染同源 `<video :src="body.stream" controls playsinline preload="metadata">`。`body.stream` 是相对路径、2 小时有效；若长时间暂停后继续播放遇到 403（`link_expired` / `bad_signature`），重新调一次 play 换新链接即可。
4. 任一失败都回退现有 iframe：`https://player.bilibili.com/player.html?bvid=<bvid>&autoplay=1`。包括：网络错误、超时、非 200、`body.ok === false`、`<video>` 的 `error` 事件（如 502/403）、bvid 无法提取。接口失败不要阻塞播放器/封面展示。
5. 可选：`expires_at` 可用于提前刷新链接；`quality` / `format` 可用于日志或 UI；`title` / `duration` 可用于展示。
6. 前端不要携带、保存或传递 Cookie；不要直接请求 B 站 playurl 或 CDN（Referer 限制 + 暴露凭证风险）。
7. `/api/bili/play` 响应不带 CORS 头，只允许同源调用；`/api/bili/stream` 带 `Access-Control-Allow-Origin: *`，供 `<video>`（含跨域场景）读取。

## 排障

| 现象 | 排查 |
| --- | --- |
| play 一直返回 `bili_cookie_invalid` | Cookie 过期/被风控：本地 `npm run doctor:bili` 验证 `.env`，再更新 Secret；`npx wrangler secret list` 确认存在 |
| play 成功但 quality 低于 64 | 可能走了匿名回退（Cookie 缺失/失效），或该视频不支持 720P；检查 Secret |
| play 成功但 `<video>` 播不了 | 查 `/api/bili/stream`：403 → 链接过期或 Cookie 已更换，重调 play 或刷新页面；502 `upstream_failed` → CDN 拒绝（确认 UA/Referer 未被改、视频是否下架），先回退 iframe |
| 所有 `/api/bili/*` 404 | 部署未生效：确认 `wrangler.jsonc` 的 `main` / `run_worker_first` 已随提交部署；`/api/v1/*` 应正常 |
| `wrangler deploy` 报 assets 缺 directory | `wrangler.jsonc` 被覆盖；保留 `assets.directory: "./docs"` |
| `wrangler dev` 报 `Incorrect type for map entry` | `apps/worker/src/index.ts` 被加了非函数导出；按文件头注释把常量移回 `bili.ts` |
| 更新 Secret 后旧页面播放 403 | 预期：签名密钥随 Cookie 变化；前端重新调 play 或刷新页面 |

## 相关文件

- `apps/worker/src/index.ts`：Worker 入口（`default { fetch }`、`handleRequest` / `buildStreamPath` 函数导出）
- `apps/worker/src/bili.ts`：解析、签名、代理实现与常量
- `wrangler.jsonc`：`main`、`assets.binding = ASSETS`、`assets.run_worker_first = ["/api/bili/*"]`、`observability.redact_query_string`
- `tests/worker-bili.test.ts`：离线用例（play 成功/回退/参数校验，stream 验签/Range/HEAD/回退/错误，Cookie 不泄露，兜底路由）
- `scripts/set-cf-secret.mjs`：写入 / 轮换 Worker Secret（支持 `--dry-run`）
- `apps/web/src/GameCard.vue`：前端播放器接入（由主代理负责；本文档只约定协议）
