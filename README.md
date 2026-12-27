# 二游资讯

二次元手游资讯聚合站：以各游戏 **B 站官方账号** 与 **官网公告** 为信源，汇总 13 款游戏的版本节点、限定卡池、当前活动、角色生日、官方影像与最新动态。

- **纯静态站点**：Vue 3 + Vite 构建，产物在 `docs/`，托管于 **Cloudflare Workers**（静态资源 + 视频解析 Worker）
- **数据自动更新**：GitHub Actions 每天北京时间 09:30 抓取，提交回 `main`
- **零后端**：无数据库、无登录；数据保存在仓库 `data/`，对外是一组静态 JSON API
- **界面**：纸 · 墨 · 朱（暖纸底 / 墨色文字 / 朱砂单点强调），按厂商标签浏览、支持搜索；移动端自适应

## 功能

- **版本行**：当前版本、下个节点（新版本或卡池排期）、距离更新 / 距卡池结束天数
- **限定卡池**：多信源（官方公告、官网、社区结构化数据）裁决，角色去重校验，武器池单列
- **当前活动 / 角色生日 / 官方影像 / 最新动态**：每张游戏卡片分块展示
- **官方影像**：左侧自绘播放器（自绘控制条：播放 / 暂停、拖动进度、音量、全屏，支持空格、方向键、M、F 等快捷键，不用浏览器默认 controls）+ 右侧竖排队列，最多 10 条，点封面或队列直接播放
- **公开 API**：`/api/v1/` 静态 JSON（同源、无鉴权、CORS 开放），端点与字段见 [docs/api/README.md](docs/api/README.md)

## 覆盖游戏

| 游戏 | 厂商 | B 站官方账号 UID |
|---|---|---|
| 原神 | 米哈游 | 401742377 |
| 绝区零 | 米哈游 | 1636034895 |
| 崩坏：星穹铁道 | 米哈游 | 1340190821 |
| 崩坏：因缘精灵 | 米哈游 | 3546886017387331 |
| 星布谷地 | 米哈游 | 3546622923377024 |
| 明日方舟 | 鹰角网络 | 161775300 |
| 明日方舟：终末地 | 鹰角网络 | 1265652806 |
| 鸣潮 | 库洛游戏 | 1955897084 |
| 蔚蓝档案 | 悠星网络 | 3493265644980448 |
| 蓝色星原：旅谣 | 蛮啾网络 | 3546569016085336 |
| 白银之城 | 乐元素 | 3546879304403742 |
| 异环 | 完美世界 | 3546636978489848 |
| 碧蓝航线 | 蛮啾网络 | 无 B 站官号；走日服 / 国际服官方公告 JSON |

## 工作原理

```
GitHub Actions（每天 09:30 CST）
  ├─ 抓取 B 站官号动态 + 官网 / 社区信源  → data/store.json
  ├─ 解析版本、卡池、活动、生日、影像        → data/ + docs/
  ├─ 下载配额内图片                          → docs/img/
  └─ 生成 feed.json / feed.rss / api/v1/      → 提交回 main
                                       │
                                       ▼
                        Cloudflare Workers Builds（npm run build + wrangler deploy）
                        ├─ 静态资源 docs/（页面 + /api/v1 + /img）
                        └─ Worker /api/bili/*（B 站视频解析 + 流代理）
```

## 数据口径

- **时间**：统一东八区（`+08:00`）；天数按东八区日历日差计算；RSS 用 `+0800`。
- **版本行**：
  - `current_version` 只认官方版本名（活动 / 快闪 / 演出 / 装扮不会被当成版本；不公布版本名的游戏显示「版本资讯更新中」）；
  - `current_version_started_at` 依次取官方「X 版本将于…上线 / 更新」公告、同期卡池开池时间（新游首版用上线日），不用前瞻 / PV 日期；
  - 下个版本已公布且日期已公布 → `next_version_at` + `days_to_next_version`；版本未公布 → 真实下个卡池节点 `next_node_*` + `days_to_next_node`；页面第三格按目标显示「距离更新 / 距卡池结束 / 距卡池开启」，拿不准就留空，不猜。
- **卡池**：官方公告（L0）→ 社区结构化（L2/L3）→ 时段骨架（L4）逐字段合并；角色经字典 / roster 校验，受人数上限、时长、噪声守卫约束；没有官方依据就不产出卡池。
- **外观奖池**（`seasonal_curios`）：抽 / 兑外观、无角色的卡池与角色池分开存储与展示。
- **图片**：站点同源地址（`/img/...`，可用 `SITE_BASE_URL` 生成绝对地址）；`*_fallback` 仅兼容保留、与主地址相同；超出本地化配额的图保留官方外链并标 `external`。
- 详细字段见 [docs/api/README.md](docs/api/README.md)。

## 公开 API

`docs/api/v1/` 为只读静态 JSON，与站点同源（`https://<站点>/api/v1/...`）：

`index`、`news` / `news/latest`、`games` / `games/<key>`、`games/<key>/news`、`games/<key>/media`、`media`、`images`、`birthdays`、`feed`。

- 统一响应信封：`{ api_version, schema_version, generated_at, generated_at_utc, count, cdn, items }`；
- 缓存：`_headers` 给 `/api/v1/*` 与 `/feed.json` 设 5 分钟缓存 + `Access-Control-Allow-Origin: *`；`/assets/*` 一年 immutable；
- 图片 URL 与 API 同源，不再依赖第三方 CDN 或 GitHub 直链；
- 完整端点、字段表、示例与版本口径：[docs/api/README.md](docs/api/README.md)（站点页面右上角「API 文档」也可查看）。

## 视频播放（Cloudflare Worker）

页面「官方影像」用站内 `<video>` 播放，Worker `apps/worker/` 提供两个同源端点：

- `GET /api/bili/play?bvid=BV...`：用 Worker Secret 的 B 站账号 Cookie 调 B 站 `view` + `playurl`，返回同源短时签名流链接（HMAC，2 小时）；
- `GET/HEAD /api/bili/stream?...`：校验签名后带 `Referer` / UA 代理 B 站视频流并转发 `Range`（206），主 CDN 失败自动尝试备用地址；
- Cookie 只存在 Worker 端，不下发浏览器、不进日志；Worker 不可用时前端自动回退 B 站官方 iframe 播放器；
- 若部署环境出口直连 B 站 API 被 412 风控，可配置 B 站 API 中转（`BILI_RELAY_URL` + `BILI_RELAY_SECRET`，HMAC 签名协议），配置后 `view`/`playurl` 经中转、失败回退直连；
- 接口、环境变量、安全说明与排障见 [apps/worker/README.md](apps/worker/README.md)。

## 本地开发

需要 Node.js 22+。

```bash
npm ci
cp .env.example .env        # 填入 BILIBILI_COOKIE（抓取用）；不抓取可跳过

npm test                    # 离线回归（304 例）
npm run feed:rebuild        # 用仓库现有 data/ 离线重建 docs/feed.json 与 api/v1
npm run crawl:once          # 联网抓取一次（需要有效 BILIBILI_COOKIE）
npm run web:dev             # 前端开发服务器（读取 apps/web/public/feed.json）
npm run build               # 构建站点到 docs/
```

其他脚本：`npm run doctor:bili`（检查 Cookie 是否有效）、`npm run verify:facts`（多信源交叉验证）、`npm run audit:news`（资讯体检）、`npm run deploy:cf`（构建并部署到 Cloudflare Workers，需要 wrangler 已登录或配置 `CLOUDFLARE_API_TOKEN`）。

## 部署

### 1. 数据抓取（GitHub Actions）

- 仓库 **Settings → Secrets and variables → Actions** 添加 `BILIBILI_COOKIE`（B 站完整 Cookie，含 `SESSDATA`）；
- 可选仓库变量 `SITE_BASE_URL`（如 `https://<your-worker>.workers.dev`）：设置后生成的数据里输出站点绝对地址，不设置则输出同源根相对路径；
- 工作流 `.github/workflows/refresh.yml` 每天 UTC 01:30（北京时间 09:30）运行：抓取 → 测试 → 验证 → 生成 `data/` 与 `docs/` → 提交回 `main`；
- 首次部署可在 Actions 里手动 **Run workflow**。

### 2. 站点（Cloudflare Workers）

- Cloudflare Workers Builds 连接本仓库：构建命令 `npm run build`，部署命令 `npx wrangler deploy`（输出目录不用填，由 `wrangler.jsonc` 的 `assets.directory = ./docs` 决定）；
- 站点只托管在 Cloudflare Workers，不使用 GitHub Pages；
- Worker 入口与静态资源路由见 `wrangler.jsonc`（`main: apps/worker/src/index.ts`，`assets.run_worker_first: ["/api/bili/*"]`，`/api/v1/*` 等仍由静态资源直接服务）；
- **Worker Secrets**（Cloudflare 控制台 → Workers & Pages → 该项目 → Settings → Variables and Secrets，或 `npx wrangler secret put <NAME>`）：

| 名称 | 必填 | 用途 |
|---|---|---|
| `BILIBILI_COOKIE` | 是（视频播放） | B 站账号完整 Cookie，仅 Worker 端使用；不写进仓库 |
| `BILI_RELAY_URL` | 可选 | B 站 API 中转根地址（出口直连被 412 风控时使用） |
| `BILI_RELAY_SECRET` | 可选 | 与 B 站 API 中转共享的 HMAC 密钥 |

- 本地预检：`npx wrangler deploy --dry-run`；本地联调：`npx wrangler dev`；
- 所有密钥都不要提交到仓库；`.env`、`.dev.vars`、`.wrangler/` 已在 `.gitignore`。

## 目录结构

```
apps/
  crawler/         抓取与解析（B 站官号、官网 / 社区信源、卡池多信源裁决）
    config/        游戏、厂商、信源、配额配置
    src/           抓取 / 解析 / 生成 feed / API / 交叉验证
  web/             Vue 3 前端（纸 · 墨 · 朱主题）
  worker/          Cloudflare Worker：B 站视频解析 + 流代理（/api/bili/*）
data/              store.json（动态库存）、健康状态、角色字典、图片清单、信源缓存
docs/              构建产物（站点 + feed.json / feed.rss / api/v1 / img）
plans/             设计约定与字段口径
scripts/           审计、交叉验证、fixture、图片同步、Secret 写入等脚本
tests/             离线回归（fixture / 固定时间，不联网）
wrangler.jsonc     Cloudflare Workers 配置
.github/workflows/ 每日抓取与提交
```

## 更新日志

- **2026-12-27** 版本行纠错（活动 / 演出 / 装扮不再当版本，版本开始时间不取前瞻 / PV 日期，新增 `days_to_next_node`）；API 与图片 URL 迁到站点同源，移除第三方 CDN / GitHub 直链；新增视频播放 Worker（B 站 Cookie 解析 + 流代理）；站点图标改为朱砂印章罗盘星
- **2026-12-24** 前端重构为「纸 · 墨 · 朱」主题；新增「全部」标签与搜索；官方影像改版（左侧内嵌播放 + 右侧竖排队列）；站点图标更换
- **2026-12-23** 限定卡池角色纠错：原神 7.3 时间格式、星铁 4.8 多角色 / 光锥 / 分窗、鸣潮联动唤取、蔚蓝档案接入官网招募源、碧蓝航线 3 UP 上限
- **2026-12-14** 白银之城公测接入；外观奖池（星布谷地 / 白银之城）独立字段
- **2026-12-04** 星布谷地公测接入；多信源交叉验证与健康检查
- **2026-11-26** 多信源卡池引擎；公开 API v1（`docs/api/v1/`）

## 说明

- 数据来自各游戏官方公开账号与官网，可能存在延迟；**以官方公告为准**。
- 游戏名称、图片、视频等内容版权归各游戏厂商所有；本项目仅供学习与交流，不做商业用途，可联系删除。
