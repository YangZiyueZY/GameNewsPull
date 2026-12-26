# 二游资讯 · 静态资讯站

基于 B 站**蓝 V 官方账号**、官方公告与社区信源的二游资讯聚合站，覆盖 13 款二次元游戏、7 家厂商（米哈游 / 鹰角网络 / 库洛游戏 / 悠星网络 / 蛮啾网络 / 乐元素 / 完美世界；米哈游、蛮啾各含多款）。站点按厂商标签页组织，每张游戏卡片展示版本节点、当前活动、角色生日、限定卡池与官方影像。全站时间统一为**北京时间（Asia/Shanghai，CST）**。

> 详细变更契约见 `plans/multi-source-banner-contract.md`。

**定位：纯静态项目。** 数据由 GitHub Actions 定时抓取并提交到仓库，站点托管在 **Cloudflare Workers**（静态资源 Worker，`wrangler.jsonc` 的 `assets.directory=./docs`；GitHub Pages 仅作备用/历史）。无需服务器、无需数据库、无需代理。

## 工作原理

```
GitHub Actions (定时)  →  抓取B站官方API + 官方/社区信源  →  生成 data/store.json
                       →  下载配额内图片到 public/img 并写 data/image-manifest.json
                       →  多信源解析卡池（pools/ + sources/ + pipeline/banners.ts）
                       →  输出 feed.json / feed.rss / api/v1/ 到 docs/
                       →  写 data/health.json（抓取 + 卡池告警）
                       →  git commit & push
                                              ↓
                                   Cloudflare Workers 托管 docs/（GitHub Pages 仅备用）
```

- **存储**：`data/store.json`（随 git 提交持久化，替代数据库；raw 字段压缩存储，约 10x 体积缩减）
- **图片**：抓取时按配额下载到 `apps/web/public/img/` 并同步到 `docs/img/`（与站点同源，Cloudflare Workers 托管）；前端 `SmartImage.vue` 按「站内相对路径 → 站点主地址 → 兼容 fallback」降级，外链长尾标 `image_status: external`
- **部署源**：`docs/` 目录；默认由 Cloudflare Workers Builds 构建部署（`wrangler.jsonc`），GitHub Pages（Settings → Pages → "main / docs"）仅作备用/历史
- **健康状态**：`data/health.json` 记录每次抓取的 `ok / degraded / stale` 状态与原因，以及 `banner_warnings` / `banner_sources` 等卡池信源告警，供 CI 与排障使用
- **嵌入 API**：`docs/api/v1/` 是公开只读的静态 JSON，与站点同源（Cloudflare Workers 托管，`_headers` 带 CORS 与 5 分钟缓存）；不直连 GitHub、不走第三方 CDN 代理；无服务端、无鉴权（详见下方「嵌入 API」一节）
- **时间**：`apps/crawler/src/utils/datetime.ts` 统一生成 `+08:00` 时间戳；天数按东八区日历日计算，RSS 用 `+0800`，前端用 `Intl` 固定 `Asia/Shanghai`

### 图片地址与配额

每张图输出三件套：主字段为**站点同源地址**（默认根相对 `/img/xxx.jpg`；数据生成端设置 `SITE_BASE_URL=https://<worker>.<subdomain>.workers.dev` 时输出 `https://…/img/xxx.jpg`），`<字段>_fallback` 兼容保留且**与主地址相同**（不再指向 GitHub），`<字段>_local` 为相对 docs 根的 `img/xxx.jpg`；覆盖 `icon_url`、`preview_images[]`、`media.items[].poster_url`、`news[].images[]`、`news[].cover`。配额（`apps/crawler/config/site.ts` 的 `IMAGE_QUOTA`）默认最新 150 条资讯、每条 ≤2 张、全局 ≤200MB；超配额长尾保留 B 站原链并标 `image_status: external`，不下载。下载记录写入 `data/image-manifest.json`（URL → local / sha1 / bytes / first_seen），RSS 有图条目附 `<enclosure>` / `<media:content>`。

## 数据抓取管线

抓取入口为 `npm run crawl:once`（脚本：`apps/crawler/src/index.ts`），全流程固定 `Asia/Shanghai`（Actions 里 `env.TZ: Asia/Shanghai`）。每次冷启动按以下顺序执行：

1. **官方账号核验**：对每个游戏调用 `x/web-interface/card`，核对 `official_verify.type === 1`（蓝 V），异常记录告警日志。
2. **增量翻页 + 一次性深度回填**：从 page 0 拉取 `x/polymer/web-dynamic/v1/feed/space`（WBI 签名 + Cookie），每页间隔 800ms；**新账号首轮做一次性深度回填**，最多翻 8 页 / 回溯 45 天，即使首屏已全部入库也继续翻——卡池公告常落在第 3~4 页（如 HSR 4.7 跃迁公告），提前停止会永久漏抓。回填完成后写 `backfill:<mid>` 状态，此后按增量早停（整页已入库即止）；不再使用持久化的 `offset:<mid>:<page>` 游标，避免陈旧游标导致静默漏抓。
3. **Opus 统一解析**（`src/extract/opus.ts`）：B 站官方账号已把图文动态切到 Opus 结构——正文在 `modules.module_dynamic.major.opus.summary.text`、图片在 `major.opus.pics[]`，而 `desc.text` 为空。统一内容模型按 `opus.summary → desc.text → rich_text_nodes → major.draw → 转发 orig` 的优先级读取文本与图片，http 图片自动升级为 https、按 URL 去重保序；`normalizeDynamic()` 只要文本或图片任一非空即保留条目，不再整类丢弃。视频（`DYNAMIC_TYPE_AV/PGC`）与转发（`DYNAMIC_TYPE_FORWARD`）走各自分支，转发会读取 orig 的 Opus 正文与图片。`src/extract/api.ts` 提供 B 站正文信源复用的统一入口。
4. **多信源卡池解析**：`src/pools/`（types / roster / resolver）+ `src/sources/`（hypergryph CMS、PRTS、Akasha、鸣潮官网、碧蓝航线日服/国际服、蔚蓝档案 Cargo、异环 nteguide、B 站正文等适配器）+ `src/pipeline/banners.ts` 组成卡池引擎。按 L0–L4 信源分级做字段级裁决，角色名经 `data/char-names.json` 与 roster 校验，并有人数上限 / 时长 / 噪声守卫；`source: 'config+bilibili'` 等旧标记保留用于兼容。`apps/crawler/config/banners.ts` 只保留**期次时段骨架**（label/start/end），不再写角色名。解析不到时 `up_banners: []`、前端隐藏卡池块，并写 `data/health.json` 的 `banner_warnings` / `banner_sources`，不回填人工角色名。旧版 B 站祈愿公告解析（`src/extract/banners.ts`）仍保留作公告文本兼容。
5. **版本识别与「下个节点」**（`src/extract/feed.ts`）：优先取话题标签 `#原神7.2版本#` 作为当前版本，前瞻/即将类话题不算当前版本；活动词表（联动、特别节目、千星、音乐会、嘉年华、版本前瞻等）避免把活动名误判成版本名。当没有更高版本号时，`next_version_kind` 为 `phase`，「下个节点」退化为**未开始的卡池期次**（如 `7.2 第 2 期`，开池时间 11-24 18:00），而不是空白或错误的高版本；`data.store` 与 feed 中保留 `next_version_kind` 字段（`version` / `phase` / `null`），前端统计块标题据此显示为「下个节点」。
6. **raw 压缩与入库**：`compactRaw()`（`src/store/json.ts`）在入库与历史行迁移时把每条原始 JSON 压缩到解析必需字段（发布者、desc、opus、draw、archive、orig 的正文/图片/视频字段），实测单条从约 10KB 降到 0.7KB（**约 10x**），且保证 `normalizeDynamic(JSON.parse(compactRaw(raw)))` 与原对象的 title/summary/images/type/url 完全一致、压缩幂等。`data/store.json` 每游戏保留最近 400 条 / 150 天内的动态。
7. **输出与本地化**：`src/utils/media.ts` 将配额内图片按 URL SHA1 缓存并下载到本地（清单 `data/image-manifest.json`），`src/utils/cdn.ts` / `cdnize.ts` 生成站点同源三件套（主地址 / 兼容 fallback / 本地相对路径）；`src/extract/feed.ts` 与 `src/extract/rss.ts` 写出 `apps/web/public/feed.json`、`docs/feed.json`、`docs/feed.rss` 及 `docs/api/v1/`，最后写 `data/health.json`。

### 兜底与陈旧保护（data/health.json）

每次抓取都写 `data/health.json`，字段含 `status`（`ok` / `degraded` / `stale`）、`checked_at`（东八区 ISO）与 `checked_at_utc`、`stale_since`、`reason`、`failed_games`、`endpoint_check`、`store_count`、`feed_generated_at`，以及卡池侧的 `banner_warnings` / `banner_sources` 等：

- **全部游戏抓取失败**（fetched=0，含 Cookie 失效时主动跳过 13 个官号）：库存为空时**不覆盖** `feed.json` / `feed.rss` 并 `process.exitCode = 1`；库存非空时用「库存 + 多信源」照常重建站点（站点不停更），状态记 `stale` 并保留 `stale_since`。无论哪种，工作流末尾的「健康检查（stale 即红灯）」步骤都会让 Actions 红灯并打 `::error::`（2026-12-23 新增；此前 stale 仍显示绿色，导致 Cookie 过期 7 天无人发现）。
- **B 站登录态**：`health.bili_login` 记录 nav 接口的 `isLogin`。为 `false` 表示 `BILIBILI_COOKIE` 已失效/未登录（nav 返回 `-101`，动态接口对匿名请求返回 `code=0` + 空列表），`reason` 会直接写「BILIBILI_COOKIE 已失效/未登录…」；本地用 `npm run doctor:bili` 自检。
- **部分游戏失败**：用其余游戏数据正常输出，状态记 `degraded` 并在日志与 `reason` 中列出失败游戏；同时对失败账号调用投稿接口做端点健康检查（`endpoint_check`），区分「账号/网络异常」与「动态接口不可用」。
- **结构性回归**（解析失败率 ≥ 20%、首屏覆盖率 < 90% 或抓取异常）才让 CI 红灯；轻度异常（> 5% 失败率或覆盖率 < 100%）只输出 `WARN`，避免个别新动态类型导致整条数据管线停摆。
- **卡池解析为空**：按 q4 隐藏卡池块并写 health 告警，不猜角色、不回填人工角色名。

### 覆盖率与告警

每个游戏抓取结束会输出一行统计，例如：

```
[crawl] game=原神 mid=401742377 pages=2 fetched=24 parsed=24 opus=15/15 coverage=100% inserted=15 停止原因=第 2 页命中已入库动态
```

- `opus=x/y`：Opus-only（`desc.text` 为空但 opus 有内容）条目中成功解析的条数 / 总条数。
- `coverage`：首屏条目成功解析并入库的比例。
- 告警与 CI 阈值见上节「兜底与陈旧保护」。

### Fixture 回归测试

真实响应的裁剪快照保存在 `data/fixtures/`：5 个首屏 `<gameKey>.json`（结构 `{ captured_at, mid, items }`，单文件 < 300KB）与 `hsr-banners.json`（HSR 前 6 页深度快照，72 条，< 1.5MB，含 4.7 跃迁/已开启公告；由 `npm run fixtures -- --pages 6 --game hsr --out hsr-banners.json` 生成）。`items` 仅保留 `id_str / type / modules.module_author / modules.module_dynamic / orig` 以控体积。

```bash
npm run fixtures        # 重新抓取 5 款游戏首屏，生成/覆盖 data/fixtures/*.json（默认 --pages 1）
npm test                # 离线运行 tests/*.test.ts（node:test + node:assert，通过 tsx）
```

`npm test`（当前 278 个用例）断言：原神 12 条 opus-only 动态 normalize 后文本与图片均非空；祈愿公告解析出 `['兹白', '莉奈娅']`、开池时间 `2026-11-24T18:00:00+08:00`；视频与转发条目不回归；5 个游戏 fixture 全部可解析；HSR 深度快照解析出 4.7 期（`2026-11-11T00:00:00+08:00` ~ `2026-12-22T15:00:00+08:00`，含星神★阿哈/银狼LV.999/火花/爻光）且已结束期次不显示；`compactRaw` 压缩后解析结果等价且幂等；原神下个节点语义（`next_version_kind='phase'`、label 含「第 2 期」）；另覆盖多信源裁决（`tests/pools.test.ts` / `sources-*.test.ts`）、站点同源图片三件套（`media.test.ts`）、静态 API 与 Cloudflare 同源地址模型（`api.test.ts`）与跨时区时间（`time.test.ts`）、多信源交叉验证的解析与裁决（`crosscheck.test.ts`）、官网资讯源与去重（`sources-news.test.ts`）、B 站 Cookie 失效判定（`bili-client.test.ts`）、feed.news 保底选取（`feed-news.test.ts`）。测试无需联网与 Cookie。

> **回归测试禁止依赖真实时钟**：对时间敏感的断言（`buildBanners` / `buildFeed` / `extractVersion` / `eventStatus` 等）必须传固定 `now`。2026-12-22 就是因为 `tests/regression.test.ts` 的 HSR 卡池用例没传 `now`，4.7 期在 12-22 15:00 到期后用例断言失败，导致 Actions 连续两天在「离线回归测试」步骤红灯、整条管线不产出数据。

## 首次部署

1. Fork / 克隆本仓库到你的 GitHub 账号
2. 仓库 Settings → Secrets and variables → Actions，新建 Secret：
   - 名称：`BILIBILI_COOKIE`
   - 值：你的 B 站完整 Cookie 字符串（含 SESSDATA 等）
3. **（可选，备用）** Settings → Pages，Source 选择 **main 分支 / docs 目录**；默认线上是 Cloudflare Workers（见「Cloudflare Workers（静态资源）」），不需要开 Pages
4. 在 Actions 页手动运行一次「刷新二游资讯」工作流（workflow_dispatch），即可看到数据
5. 之后定时任务每天 **UTC 01:30 = 北京时间 09:30** 自动刷新（`.github/workflows/refresh.yml` 的 cron 用 UTC，不要按北京时间改；工作流 `env.TZ: Asia/Shanghai`，commit message 形如 `chore: 定时刷新资讯 2026-11-26 09:30 (CST)`）

> **⏰ 先记住这条：GitHub 的 `on.schedule.cron` 按 UTC 解析，不是北京时间。**
> 官方文档 [Events that trigger workflows → schedule](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)：
> *"By default, scheduled workflows run in UTC. You can optionally specify a timezone using an IANA timezone string."*
>
> | 期望触发时刻 | 该写的 cron | 说明 |
> | --- | --- | --- |
> | 北京 09:30 | `'30 1 * * *'` | ✅ 本仓库当前值（北京 = UTC+8，东八区无夏令时） |
> | 北京 09:30（误把本地时间当 UTC 写） | `'30 9 * * *'` | ❌ 实际在北京 17:30 触发，整体晚 8 小时 |
>
> 工作流顶部的 `env.TZ: Asia/Shanghai` **只影响步骤里的 shell / node**（`date`、commit message、代码内时间戳），对调度没有任何作用。
> 新版 GitHub 也支持在同一条 schedule 下加 `timezone: 'Asia/Shanghai'`（此时 cron 直接写北京时间 `'30 9 * * *'`）；本项目仍用纯 UTC 值，兼容性最稳。

### 排障：每日刷新「跑是跑了，但不在 09:30」

1. 先看 Actions 里每次运行的 **「触发自检」** 步骤，或 Job Summary：它会打印 `github.event.schedule`（**GitHub 实际注册的那条 cron**）与当次 UTC / 北京时间。这一行是判断「配置写错」还是「调度排队推迟」的唯一依据。
2. 再看 `data/health.json` 的 `trigger` 字段：

```json
"trigger": {
  "event": "schedule",
  "schedule": "30 1 * * *",
  "at_utc": "2026-12-02T01:30:20Z",
  "at_cst": "2026-12-02T09:30:20+08:00",
  "expected_utc": "2026-12-02T01:30:00Z",
  "offset_minutes": 0
}
```

`offset_minutes` 约等于 0 → 准时；**约等于 480（+8 小时）→ cron 里写的是北京时间**，按上表改回 UTC；几十分钟量级 → 官方承认的整点高负载排队，属正常抖动（日志里超过 90 分钟会打 WARN）。
3. 改了 cron 仍不生效：GitHub 对 schedule 有缓存，去 Actions → 选中工作流 → 右上角 `···` → **Disable workflow 再 Enable**（或随便改一行 workflow 再推一次）强制重新注册。

### 排障：Actions 变红 / 数据 stale（B 站 Cookie 过期）

**症状**：`data/health.json` 的 `status: "stale"`、`failed_games` 列出全部 13 款游戏、`endpoint_check` 全 `false`、`bili_login: false`、`reason` 写「BILIBILI_COOKIE 已失效/未登录」；所有游戏的 `feed.news` 停在 Cookie 过期那天（只有官网资讯源覆盖的星布谷地/白银之城还在更新），卡池停在旧期次。

**原因**：`BILIBILI_COOKIE`（`SESSDATA`）过期或被登出/风控。nav 接口返回 `code=-101 账号未登录`（但 `data.wbi_img` 仍会给，旧实现因此只报「获取 WBI key 失败: -101」），而动态接口对匿名请求返回 `code=0 + 空列表`，不是报错。

**处理**：
1. 浏览器重新登录 bilibili.com → 任意接口请求头里复制完整 Cookie（至少 `SESSDATA` / `bili_jct` / `DedeUserID` / `buvid3`）；
2. 更新 **GitHub → Settings → Secrets and variables → Actions → `BILIBILI_COOKIE`**，同时更新本地 `.env`；
3. 本地先验证：`npm run doctor:bili`（应输出 `isLogin = true` + 动态接口 `items > 0`）；
4. 到 Actions 手动 **Run workflow**；成功后 `health.status` 回 `ok`、`bili_login: true`。

**不要再让绿色掩盖 stale**：工作流末尾新增「健康检查（stale 即红灯）」步骤——`health.status !== ok` 时打 `::error::` 并退出码 1（数据仍先提交，站点照常用库存 + 多信源重建）。另：本地多次连续重跑全量 `crawl:once` 容易触发 B 站风控/登出，验证改动优先跑 `npm test` + `npm run doctor:bili`，不要反复全量抓。

## 本地开发

```bash
npm install
cp .env.example .env        # 填入 BILIBILI_COOKIE

npm run doctor:bili         # B 站 Cookie 体检（登录态 + 动态接口抽样，更新 Cookie 后先跑它）
npm run crawl:once          # 抓取一次，生成数据并本地化图片
npm run audit:news          # 全站资讯体检（重复 / 错挂 / 坏数据 / 过期）
npm run web:dev             # http://localhost:5173 （dev 有图片代理）
npm run web:build           # 构建到 docs/（纯静态，无代理）
npm run verify:facts        # 多信源交叉验证（官网 CMS / App Store / bwiki / 垂媒 对照 feed）
npm run fixtures            # 更新首屏 fixture 快照
npm test                    # 离线回归测试（当前 278 个用例）
```

本地 dev 模式保留 Vite 图片代理便于调试；构建后的 `docs/` 是纯静态：配额内图片走本地文件、由站点同源 `/img/` 提供，配额外图片保留官方 B 站原链并标 `external`。前端所有日期用 `Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', ... })` 固定北京时间，不跟随浏览器时区。

## 数据来源（全部蓝 V 核验）

| 游戏 | 厂商 | B站 UID | 认证信息 |
|---|---|---|---|
| 原神 | 米哈游 | 401742377 | 原神官方账号（蓝 V） |
| 绝区零 | 米哈游 | 1636034895 | 绝区零官方账号（蓝 V） |
| 崩坏：星穹铁道 | 米哈游 | 1340190821 | 崩坏：星穹铁道官方账号（蓝 V） |
| 崩坏：因缘精灵 | 米哈游 | 3546886017387331 | 崩坏：因缘精灵官方账号（蓝 V） |
| 星布谷地 | 米哈游 | 3546622923377024 | 星布谷地官方账号（蓝 V，130 万粉） |
| 明日方舟 | 鹰角网络 | 161775300 | 明日方舟官方账号（蓝 V） |
| 明日方舟：终末地 | 鹰角网络 | 1265652806 | 《明日方舟：终末地》官方账号（蓝 V） |
| 鸣潮 | 库洛游戏 | 1955897084 | 鸣潮官方账号（蓝 V） |
| 蔚蓝档案 | 悠星网络 | 3493265644980448 | 蔚蓝档案官方账号（蓝 V） |
| 蓝色星原：旅谣 | 蛮啾网络 | 3546569016085336 | 蓝色星原：旅谣官方账号（蓝 V） |
| 白银之城 | 乐元素 | 3546879304403742 | 白银之城官方账号（蓝 V） |
| 异环 | 完美世界 | 3546636978489848 | 《异环》官方账号（蓝 V） |
| 碧蓝航线 | 蛮啾网络（manjuu） | — | 国服 B 站官号 mid 未确认，`bili: false`；只走日服 / 国际服官方 JSON |

共 **13 款游戏**，其中《蓝色星原：旅谣》2026-11-26 正式公测，`stage` 已由 `prelaunch` 改为 `live` 并接入「弦定观测」卡池解析；《星布谷地》（官方英文名 *Petit Planet*，官网 `planet.mihoyo.com` / 海外 `planet.hoyoverse.com`）2026-12-04 全球公测，`stage: 'live'`、`release.date: 2026-12-04`；《白银之城》（乐元素，官网 `silverpalace.cn` / `silverpalace.leyuansu.com`，海外 `silverpalace.elementagames.com`）2026-12-14 11:00 全球公测，`stage: 'live'`、`release.date: 2026-12-14T11:00:00+08:00`。每次运行都会对有 mid 的账号调用 `x/web-interface/card` 复核 `official_verify.type === 1`，异常会在日志里告警；碧蓝航线无 B 站 mid，跳过该核验。

### 网站图标与 Manifest

`apps/web/public/` 下的 `favicon.svg`、`favicon-32.png`、`apple-touch-icon.png`、`icon-192.png` 与 `icon-512.png` 是站点图标资源（2026-12-24 更换）；`site.webmanifest` 提供 PWA 元数据，`theme_color` / `background_color` 均为 `#f1ece2`（暖纸底），并声明 192×192 与 512×512 两个 PNG 图标。图标为**朱砂印章**（`#b7412a` 渐变圆角方块 + 纸白细线边框）+ 居中纸白**八芒罗盘星**（中心朱砂圆点）：像一枚盖在纸刊上的报头印章，与「纸 · 墨 · 朱」主题同一套颜色；PNG 由 `favicon.svg` 经 Chromium 渲染生成（32 / 180 / 192 / 512）。2026-12-27 第二次改版：第一版「墨底星轨」被嫌丑后换成朱印罗盘。

## 刷新频率与体积控制

- Actions 每天北京时间 09:30（UTC 01:30）跑一次，也可手动触发
- `feed.news` 总计 500 条（按发布时间倒序）；**每款游戏保底最近 5 条**再按时间补齐（`extract/feed.ts` 的 `selectFeedNews`），否则大补抓后安静期游戏（如因缘精灵）会被整块挤掉；
- `data/store.json` 每游戏保留最近 400 条 / 150 天内的动态；raw 字段压缩存储（约 10x），控制仓库体积
- 图片按 URL 的 SHA1 命名并缓存，重复图片不重复下载；新闻图只下沉**最新 150 条 × 每条 ≤2 张**，全局 ≤**200MB**（`apps/crawler/config/site.ts` 的 `IMAGE_QUOTA`，可用 `IMAGE_NEWS_MAX_ITEMS` / `IMAGE_PER_ITEM` / `IMAGE_MAX_BYTES` 覆盖），超配额长尾保留 B 站原链并标 `external`
- 站点同源托管：默认输出根相对地址（`/img/…`），跟随 workers.dev 或自定义域；`_headers` 给 `/api/v1/*`、`/feed.json` 5 分钟边缘缓存（`/assets/*` 一年 immutable），不再有第三方 CDN 12 小时缓存问题
- 站点全相对路径（`base: './'`），支持 workers.dev、自定义域与子路径部署；如需数据里的绝对地址，在数据生成端设置 `SITE_BASE_URL`

## 厂商标签页 / 当前活动 / 角色生日

前端按厂商把 13 款游戏分成 7 个标签页，默认选中「米哈游」；切换标签会同步 `#publisher=<key>` 深链，支持左右方向键 / Home / End。标签顺序与厂商配置在 `apps/crawler/config/publishers.ts`。

每张游戏卡片新增两个数据块：

- **当前活动**：来自 `apps/crawler/config/curation.ts` 的人工种子 ∪ 官方动态自动识别（活动 / 限时 / 复刻 / 预下载 / 测试 / 预约等关键词），最多 3 条，按「进行中 → 即将开始 → 时间待定 → 最近结束」排序，附官方动态链接。没有活动数据的卡片不渲染该块。
- **角色生日**：从官方 `#角色# #生日快乐#` 动态学习 MM-DD，按「今天 / 未来 30 天 → 过去 30 天 → 其余」排序，最多 4 条；跨运行累积到 `data/birthdays.json`。绝区零等账号的生日动态多为互动抽奖、同一角色日期不一致，不做发布日推断；**没有生日数据的游戏完全隐藏该块**，不显示空占位。原神是当前唯一稳定可学习生日数据的游戏。

预约阶段的游戏（当前仅崩坏：因缘精灵）使用 `stage: 'prelaunch'`：卡片显示「未开放下载 · 预约中」、官方账号入口与预热里程碑，隐藏版本统计与卡池；《蓝色星原：旅谣》2026-11-26 公测、《白银之城》2026-12-14 11:00 公测，均已转为 `stage: 'live'`，显示正式卡片与官方下载。白银之城的抽取对象是「动机」（「限时独白」体系），外观奖池「拾星入夜」按当季奇物口径处理，不写进角色卡池。

`feed.json` 已升级到 `schema_version: 4`：保留 v3 的顶层 `publishers` 与每款游戏的 `publisher_key / publisher_name / publisher_color / stage / official_account / download / release / events / birthdays` 等字段；顶层新增 `generated_at_utc`（与 `generated_at` 同为 UTC 绝对时刻，后者固定 `+08:00`），卡池 `up_banners[]` 新增 `pool_name / pool_type / pool_type_label / confidence / sources`（旧字段全部保留）。所有时间字段（`published_at` / `preview_start_at` / `facts_checked_at` / 健康 `checked_at` 等）为东八区 ISO，另并列 `checked_at_utc`；RSS `lastBuildDate` / `pubDate` 为 `+0800`，天数按东八区日历日计算。无网络时可用 `npm run feed:rebuild` 从 `data/store.json` 离线重建。

## 限定卡池

卡池角色由多信源引擎产出，不再靠手改配置：官方公告（hypergryph CMS / 鸣潮官网 / 碧蓝日服与国际服 / B 站正文等 L0）、社区聚合（PRTS / Akasha / 蔚蓝档案 Cargo / 异环 nteguide 等 L2/L3）与人工时段骨架（L4）一起进入 `apps/crawler/src/pools/` 的裁决器，按 L0–L4 分级做字段级合并，角色名经 `data/char-names.json` 与 roster 校验，并受人数上限 / 时长（1h–90 天）/ 噪声守卫约束。旧字段 `label / characters / start_at / end_at / status / days_remaining / source` 全部保留；`up_banners[]` 新增 `pool_name / pool_type / pool_type_label / confidence / sources`，武器池单列不进 `current_up_characters`。`apps/crawler/config/banners.ts` 只维护期次时段（label/start/end，结束时间未公布时为 `null`），**不再写角色名**。解析不到时 `up_banners: []`、前端隐藏卡池块并写 health 告警，不猜角色。

### 外观奖池（`seasonal_curios`，2026-12-04 新增 / 2026-12-14 扩展）

《星布谷地》的「星海唤舟」是**外观池**——抽的是服饰套装 / 主题家具，另有「奇兑」用「小星线 / 小积木」兑换当季外观（货币「奇物海哨」，重复转化「奇物星布」），**没有角色**。
这种内容不进 `up_banners`（会被「无 UP 角色」守卫丢成空壳，也会污染 `current_up_characters`），而是走独立字段 **`seasonal_curios[]`**，前端卡片渲染成与「限定卡池」同款的「外观奖池」块（期次 / 类型 / 物件名 / 剩余天数 / 期间）。2026-12-14 起《白银之城》的「拾星入夜」（10 枚珍宝彩蛋、抽满拿全）也走这条管线（信源 `bili-dynamics-curios`，B 站官号正文，L0），`kind` 仍为 `other`、中文标签由 `kind_label` / `channel_label` 覆盖，块标题保持中性避免张冠李戴。

- **信源**：官方概率公示 JSON（`prod-gacha-public-cn-outer.hygxbgd.com/api/v1/gacha/public/activities?region=cn&lang=sc`，tier **L0**、无签名无登录），登记在 `apps/crawler/src/curios/registry.ts`，适配器 `apps/crawler/src/sources/planet/gacha.ts`。
- **解析口径**：`base_pool_type` 1=星海唤舟 / 3=奇兑；`probability_type` 1=服饰套装 / 2=主题家具 / 3=服饰奇兑 / 4=家具奇兑；期间取正文首行「A ~ B」，起止**必须成对**解析成功，否则整体记 null（不拿半个时间蒙）。
- **裁决**：与卡池同一套状态口径（进行中 / 未开始 / 已结束 / 时间待定 + `days_remaining` 按东八区日历日）；进行中按结束时间升序，已结束最多留 2 条；信源全挂时**保留上一版数据**并写 `health.curio_warnings`，不会把已有奇物清空。
- **口径说明**：官方公示里「奇物名」即当期外观物件名（如服饰套装「寻梦星河」），所以 `pool_name` 与 `items[0]` 同名，前端用「类型 + 奇物名」展示，不重复堆两个同样的词。

### 嵌入 API（给第三方站点/脚本用）

`docs/api/v1/` 提供公开**只读**静态 JSON：`index`（端点总览）、`news` / `news/latest`（资讯）、`games` / `games/<key>`（游戏状态与卡池）、`games/<key>/news` / `games/<key>/media`（按游戏切片的资讯与影像）、`media`、`images`（全站图片索引：站点地址 / 兼容回退 / 本地相对路径）、`birthdays`、`feed`（全量镜像）。游戏对象新增 `current_version_started_at` / `next_version_at`，**版本更新时间可以直接取用**，不必自己按天数反推。站点托管于 Cloudflare Workers，API 与图片跟站点同源（`/api/v1/`、`/img/`；数据生成端设置 `SITE_BASE_URL` 时输出站点绝对地址）；`_headers` 已给 `/api/v1/*` 与 `/feed.json` 设置 `Access-Control-Allow-Origin: *` 与 5 分钟缓存，第三方可直接 fetch，不直连 GitHub、不走第三方 CDN 代理。静态 API **无服务端逻辑、不设鉴权**（唯一的动态端点是视频播放用的 `/api/bili/*`，见「视频播放」一节）；统一响应信封（含 `api_version` / `schema_version` / `generated_at` / `generated_at_utc` / `count` / `cdn` / `items`）、完整字段表、UI 区块 ↔ API 对照与图片对象结构详见 [docs/api/README.md](docs/api/README.md)，这里不重复。镜像同步写在 `apps/web/public/api/v1/`。

## 目录

```
.github/workflows/refresh.yml    定时刷新 + 提交（env.TZ: Asia/Shanghai）
apps/crawler/
  config/
    games.ts / publishers.ts    游戏 UID / 厂商（含碧蓝航线 bili:false）
    site.ts                     站点基址（SITE_BASE_URL）/ 旧地址识别用仓库标识与 IMAGE_QUOTA 图片配额
    banners.ts                  卡池期次时段骨架（不再写角色名）
    curation.ts                 当前活动人工种子
    crosscheck.ts               交叉验证信源登记（分级 / 入口 / 验什么 / 离线快照）
  src/sources/
    bilibili/                   客户端（WBI 签名 / Cookie）
    crosscheck/                 交叉验证信源的纯解析器（CMS / meta / App Store / MediaWiki / HTML 列表 / RSS）
    planet/                     星布谷地「星海唤舟 / 奇兑」官方概率公示（外观奖池，L0）
    silverpalace/               白银之城官网公告接口（限时剧目/独白 + 概率/保底，L0）
    hypergryph/ / prts/ / akasha/ / kuro/ / azurlane/ / bluearchive/ / nte/ / bili/
                                官方与社区信源适配器 + registry.ts / http.ts
  src/pools/                    types / roster / resolver（卡池分级裁决）
  src/curios/                   外观奖池（seasonal_curios）：types / apply / registry，与卡池并列但独立
  src/pipeline/banners.ts       信源 → feed 卡池流水线
  src/extract/
    opus.ts                     Opus 统一内容模型（文本 / 图片 / 标题）
    banners.ts                  旧版祈愿公告解析（保留兼容）
    api.ts / rss.ts             API 端点与 RSS 输出（时间 +0800）
    normalize.ts                动态归一化（视频 / 图文 / 转发）
    feed.ts                     版本识别 / 下个节点 / 活动生日 / feed 构建
    calendar.ts                 活动状态 / 生日学习 / 下一次生日（纯函数）
  src/index.ts                  深度回填 + 生日簿落盘 + 覆盖率告警 + health 兜底
  src/rebuild.ts                离线重建 feed（feed:rebuild）
  src/store/json.ts             无状态 JSON 存储 + raw 压缩（compactRaw）
  src/utils/
    datetime.ts                 东八区时间源（toCstIso / cstDayKey / rfc822Cst）
    media.ts                    配额内图片本地化
    cdn.ts / cdnize.ts          站点同源地址（主地址 / 兼容 fallback / 本地相对路径）生成
    wbi.ts                      B 站签名
apps/web/                       Vue 3 + Vite 前端（厂商标签页 / 活动 / 生日卡片）
  src/components/SmartImage.vue 图片三级降级（站内 local → 站点主地址 → 兼容 fallback）
  src/lib/format.ts             日期格式化固定 Asia/Shanghai
data/store.json                 持久状态（随 git 提交，raw 压缩）
data/health.json                抓取与卡池健康状态（ok / degraded / stale）
data/birthdays.json             跨运行累积的角色生日簿
data/char-names.json            角色名字典（多信源裁决用）
data/image-manifest.json        图片 URL → 本地副本元信息（抓取时落盘）
data/source-cache/              信源离线快照（offline 模式只读本地）
data/fixtures/                  首屏 + HSR 深度快照（fixture 回归测试用；新游无 fixture 自动跳过）
data/image-cache.json           图片下载缓存状态
data/external-news.json         官网资讯源采集结果 + 去重明细（抓取时落盘，离线重建读取）
data/audit-news.json            资讯体检报告（npm run audit:news 生成）
scripts/snapshot-fixtures.ts    fixture 抓取脚本（--pages / --game / --out）
scripts/audit-news.mjs          全站资讯体检（重复 / 错挂 / 坏数据 / 状态与时间不符）
tests/                          opus / banners / 池裁决 / 图片 / API / 时间离线回归测试
docs/                           构建产物（Cloudflare Workers 托管源；Pages 仅备用）
  feed.json / feed.rss          资讯 feed（schema_version 4）
  img/                          本地化图片（站点同源 /img/）
  api/v1/                       静态嵌入 API（index/news/games/media/images/birthdays/feed）
```

## 注意

- `BILIBILI_COOKIE` 存于 GitHub Secrets，不要提交到仓库；Cookie 过期需更新 Secret（碧蓝航线无 B 站 mid，不走该路径）
- 抽取为规则实现，官方文案格式变化时需调整正则或信源适配器；角色/卡池解析不到时宁可隐藏，不猜测、不回填人工角色名
- 图片下载有硬配额（最新 150 条 × ≤2 张、全局 ≤200MB），超出的长尾保留外链并标 `external`；站点同源托管，`_headers` 对 `/api/v1/*`、`/feed.json` 设 5 分钟边缘缓存，数据刷新后 5 分钟内可见
- 嵌入 API 是**静态 JSON 文件**，没有服务端、没有鉴权、没有写入或查询接口；第三方直接读站点同源 `/api/v1/`（或配置 `SITE_BASE_URL` 后的绝对地址；信封与图片对象见 [docs/api/README.md](docs/api/README.md)）
- 仅供个人学习，内容版权归各游戏官方所有

## 2026-11-26 增量修复（卡池口径）

1. **当期限定角色只取当前批次**：current_up_characters 只统计 status=进行中 的角色池，且限制在「开始时间最晚的那一批（24h 内）」；名称归一化后去重（「千冶•刃」与「千冶·刃」视为同一人）。旧版本里缺结束时间的池子（如原神 7.1「莓色香颂」）不会再混进当期。
2. **同一卡池的多源记录合并**：新增两条合并规则——起止同小时桶 + 角色有交集 → 同一期；结束时间相同 + 恰好一方缺开始时间 + 角色有交集 → 同一期。星铁此前「Akasha 3 人池 + B 站 1 人池」各显示一张卡的问题已消除，且角色取并集（B 站只写 1 人时不会吞掉另外两名 UP）。
3. **武器池不再展示**：没有武器名的半成品一律从 up_banners 移除（前端也做了过滤，兼容旧 feed）。将来若要恢复，需要先补全武器名解析。
4. **《碧蓝航线》接入 B 站官号**：mid=233114659（「碧蓝航线」，蓝 V，387 万粉）。用 npx tsx scripts/fetch-one-game.ts azurlane 3 可单独补抓，不必跑全量 crawl。同时修了 feed.news 的截断顺序——现在先按发布时间倒序再取 500 条，否则新补抓的游戏会因排在 store.json 尾部而被截掉（表现为「卡片没有任何消息」）。
5. **《异环》新增「协定卡池」字段**：games[].pact_banners[]（与 up_banners 并列，前端单独渲染「协定卡池」块，API 同步输出）。数据来自异环官方 B 站动态里的「「X」限定棋盘 + 限定 S 级角色「Y」」；官方措辞是「限定棋盘」，本站按用户口径统一叫「协定卡池」；起点若只写了「版本更新后」，用原文版更日 05:00 近似并在 note 标注。

验证：npm test 139 用例全绿；上述五点在 docs/feed.json 与局域网预览中逐条核对通过。

### 2026-11-26 二次修正（展示口径）

- **当期限定角色**：只统计 `status=进行中` 的角色池，且限于「开始时间最晚的那一批」；已结束/缺时间的一律不进。
- **已结束期次最多 2 条**：`visiblePools()` 对每个游戏只保留最近 2 条已结束卡池（进行中/未开始不限），历史期次不再刷屏。
- **空壳卡池直接丢弃**：没有 UP 角色的角色池（如 Akasha 只给池名）、起止时间都为空的解析残片，一律不展示（同时写 `banner_warnings`）。武器池仍整体不展示。
- **时间补齐（有锚点才补）**：缺结束时间的池用「下一期开池时间」近似（间隔 ≤60 天，note 标注）；鸣潮「版本更新后」用同篇维护窗口结束时刻锚定；蔚蓝档案「维护结束后」按当日 14:00 近似；仍缺起点但结束时间在未来的池判为「进行中」。
- **同名跨源合并**：池名相同且时间不冲突即视为同一期（鸣潮官网公告缺时间、B 站公告缺角色，合成一个池），解决「同一角色两张卡」与「角色显示不全」。
- **蔚蓝档案**：只认中文招募池名（英文标题不再当池名），没有招募时间直接跳过。
- **异环**：`pact_banners` 只保留有角色、有时间的池；无 UP 无时间的残片（如「预言终幕时」）不再出现。

## 2026-12-04 纳入《星布谷地》+ 多信源交叉验证 + 当季奇物

0. **新增「当季奇物」（外观池）**：星布谷地的「星海唤舟」抽的是服饰套装 / 主题家具，另有「奇兑」换外观，没有角色。新增独立字段 `seasonal_curios[]` 与独立管线 `src/curios/`（信源 `planet-gacha`，官方概率公示 JSON，L0），卡片上以与「限定卡池」同款样式渲染「当季奇物」块；`up_banners` / `current_up_characters` 保持角色语义不变。首跑解析出 6 条：寻梦星河、寻梦星辰（服饰套装·星海唤舟）、花野栖居（主题家具）、云摇晴空、乌有雨（服饰奇兑·小星线）、露芽星（家具奇兑·小积木），全部进行中。
1. **新游接入：《星布谷地》（`petitplanet`）**。信源是 B 站蓝 V 官号「星布谷地」（mid `3546622923377024`，130 万粉，`official_verify.type === 1`，签名「居谷地，见繁星。12 月 4 日全球上线」）。2026-12-04 09:00 全球公测 → `stage: 'live'`、`release.date = 2026-12-04T00:00:00+08:00`；官网 `planet.mihoyo.com`、海外 `planet.hoyoverse.com`，官方英文名 **Petit Planet**（官网 keywords 原文）。B 站动态首屏 60 条全部解析成功、覆盖率 100%，接入即出卡片（版本行显示「版本资讯更新中」，因为官号还没发版本公告——不编造）。
2. **新增多信源交叉验证（`npm run verify:facts`）**：登记 6 个 B 站以外的权威信源（官网 CMS / 海外官网 meta / App Store / bwiki / 游民星空 / 游研社 RSS），逐字段对照 `docs/feed.json` 并输出 `data/crosscheck.json`；CI 每天抓完自动跑一遍（`continue-on-error`，不阻断发布）。首次跑：上线日四源一致 `agree`；下个版本 `feed_behind`（海外官网已写 1.0「沐雪季」12-11，官号没发）；资讯新鲜度 `agree`。详见上文「多信源交叉验证（B 站官号之外）」。
3. **口径修正**：`GAME_TAG_RE` 补「星布谷地 / Petit Planet」，避免生日话题标签被当角色名；`curation.ts` 补两条官网来源的里程碑（1.0 版本 12-11、星海唤舟服饰上新；「当前活动」最多 3 条且「进行中」按结束时间排，公测周官号自己的活动先占满，这两条会在 12-06 之后自动上卡）；README 里「12 款游戏 / 8 家厂商 / 8 个标签页」与 `PUBLISHERS.length`（7）对齐为「13 款 / 7 家 / 7 个标签页」。
4. **验证**：`npm test` 193 用例全绿（新增 `tests/crosscheck.test.ts` 15 条：解析、去重、严格源冲突、feed_behind、新鲜度口径）；`npm run crawl:once` 13 款游戏全成功（`store` 1349 条）、`health.status = ok`；`npm run verify:facts` 输出 `conflicts=0`。

## 部署（GitHub Actions 定时抓取 + Cloudflare Workers 托管）

> 默认线上：Cloudflare Workers 静态资源（`wrangler.jsonc`，Worker 名 `gamenewspull`，产物 `docs/`）；GitHub Pages 仅作为备用/历史托管。
> 数据仍由 GitHub Actions 每天抓取并提交回 `main`，Cloudflare Workers Builds 负责构建部署（`npm run build` + `npx wrangler deploy`）。
> fork 到别的仓库时无需改代码：工作流会把 `SITE_OWNER` / `SITE_REPO` 设成当前仓库（仅用于识别旧版数据里的旧地址并归一化，站点链接不再依赖仓库名）。
> 可选：在 Actions 的 env / 仓库变量里设置 `SITE_BASE_URL=https://<worker>.<subdomain>.workers.dev`，数据里的地址会输出该站点的绝对地址；不设置则输出同源根相对路径。

### 一次性配置（5 步）

1. 把仓库推到 GitHub（默认分支 `main`），确认 `data/`（含 `store.json`、`char-names.json`、`source-cache/`）与 `docs/` 都已提交。
2. **Settings → Secrets and variables → Actions → New repository secret**：新增 `BILIBILI_COOKIE`，值为完整 B 站 Cookie（含 `SESSDATA`，用于官方号动态接口的风控）。
3. **（可选，备用）Settings → Pages → Build and deployment → Source: Deploy from a branch → main / docs**；默认线上用 Cloudflare Workers（见「Cloudflare Workers（静态资源）」），不需要开 Pages。
4. **Actions → 刷新二游资讯 → Run workflow** 手动跑一次（首次会做深度回填，耗时较长）。
5. 之后每天 **UTC 01:30 = 北京时间 09:30** 自动运行；也可随时手动触发。

### 每次运行做什么

| 步骤 | 命令 / 动作 | 说明 |
|---|---|---|
| 安装依赖 | `npm ci` | Node 22 + npm 缓存（`cache: npm`） |
| 回归测试 | `npm test` | 302 个离线用例（时区 / 卡池解析 / 外观奖池 / 官网资讯 / B 站登录态 / news 选取 / API 契约 / 交叉验证），失败则本次不产出 |
| 抓取与生成 | `npm run crawl:once` | 13 款游戏的 B 站官号 + 各信源 → `data/` 与 `docs/` |
| 交叉验证 | `npx tsx scripts/crosscheck.ts` | 官网 CMS / 海外官网 / App Store / bwiki / 垂媒 与 feed 逐字段对照 → `data/crosscheck.json`（`continue-on-error`，不阻断发布） |
| 资讯体检（本地/可选） | `npm run audit:news` | 逐游戏扫描 500 条资讯与卡池/活动字段（重复、错挂、坏链接、跨游戏提及、状态与时间不符…）→ `data/audit-news.json`；`--strict` 时 med 也判失败 |
| 保住构建产物 | 复制 `docs/img`、`docs/api` → `apps/web/public/` | 防止下一步 vite 清空 `docs/` 时把图片与 API 弄丢 |
| 构建站点 | `npm run web:build` | 产出 `docs/`（含 `docs/api/v1/*`） |
| 摘要 + 制品 | 打印 `generated_at` / health，上传 7 天制品 | 便于排查 |
| 提交推送 | `git add data/ docs/` + commit + push | **数据发布方式见下** |

### 数据如何提交 / 发布（默认方案）

- **提交回 main**：工作流把 `data/`（库存、健康、生日簿、角色字典、图片清单、信源快照）与 `docs/`（站点 + API JSON）直接 commit 到 `main`，commit message 形如 `chore: 定时刷新资讯 2026-11-26 20:35 (CST)`。
- **发布**：默认由 Cloudflare Workers 托管 `docs/`（API 与站点同源，`/api/v1/`、`/img/`；workers.dev 或自定义域）。GitHub Pages 仅备用/历史：若启用，从 `main / docs` 直接托管，`https://<owner>.github.io/<repo>/`，API 在 `/api/v1/`。
- **并发与失败**：`concurrency: refresh`（不取消进行中的运行）；抓取全失败时：库存为空则保留上一版 `feed.json`/`feed.rss` 不覆盖，库存非空则用库存 + 多信源重建；`data/health.json` 记 `stale`，工作流末尾「健康检查（stale 即红灯）」步骤会 `exit 1` 让 Actions 变红（步骤在提交之后，数据仍照常提交）。
- **体积控制**：`data/image-manifest.json` 记录图片字节数，配额 `最新 150 条资讯 × 每条 ≤2 张 / 全局 ≤200MB`（`config/site.ts` 的 `IMAGE_QUOTA`）。

#### 可选：改成「发布制品」而不污染 git

如果不想每天提交二进制图片，可以把 Pages 源改为 *GitHub Actions*，并在工作流末尾加：

```yaml
      - uses: actions/configure-pages@v5
      - uses: actions/upload-pages-artifact@v3
        with:
          path: docs
      - uses: actions/deploy-pages@v4
```

同时给 job 加 `permissions: { contents: read, pages: write, id-token: write }`，并去掉「提交并推送」这一步。
注意：`data/store.json` 是增量抓取的唯一“数据库”，**无论如何都要提交回仓库**，否则每次都会从零回填。

### 站内 API 文档

页面右上角的 **「API 文档」** 按钮会打开完整的 API 文档页：左侧目录 + 右侧长文，覆盖基址（按当前访问源 `location.origin` 动态拼出，不写死子域）、全部端点（读 `api/v1/index.json` 自描述）、**实时数据覆盖表**（逐款核对版本 / 更新时间 / 卡池角色 / 资讯 / 影像是否都有数据）、游戏 / 卡池 / 活动 / 生日字段表、版本更新时间口径、静态图片「站点主地址 / 兼容 fallback / 本地相对路径」与 `images.json`、界面区块 ↔ API 对照、可复制示例与缓存限制。
信源侧接口（Akasha、鹰角 CMS、PRTS、库洛、悠星、蛮啾、异环等）的端点与字段口径见 [plans/multi-source-banner-contract.md](plans/multi-source-banner-contract.md) 第 4 节「信源适配器」。

## 每日抓取的信源清单（Actions 实际调用）

每天 09:30 的运行会依次调用下列信源（`apps/crawler/src/sources/registry.ts` 注册，日志里会打印每个源贡献的候选数）：

| 信源 id | tier | 覆盖游戏 | 抓什么 |
|---|---|---|---|
| `hypergryph-cms` | L0 | 明日方舟 / 终末地 | 鹰角官网公告 CMS（特许寻访 / 重构寻访 / 限定寻访 / 版本维护时间） |
| `kuro-site` | L0 | 鸣潮 | 官网公告 JSON（活动唤取、武器唤取） |
| `azurlane-jp` / `azurlane-en` | L0 | 碧蓝航线 | 日服公告（含维护窗口）/ 国际服 WP REST |
| `bili-dynamics` | L0 | 蓝色星原 / 原神 / 鸣潮 / 蔚蓝档案 / 星铁 / 异环 | 库内 B 站官方正文（由上一步抓取产生，不进网络） |
| `prts-smw` | L2 | 明日方舟 | PRTS SMW `ask` + 卡池一览 wikitext（常驻轮换） |
| `akasha` | L2 | 原神 / 星铁 / 绝区零 | 卡池日历（池名 + 绝对起止 + 版本） |
| `bluearchive-cargo` | L2 | 蔚蓝档案 | 日服/国际服卡池表（仅交叉校验，不渲染国服） |
| `nte-guide` | L2 | 异环 | 角色名单（用于角色名校验） |
| `planet-gacha` | L0 | 星布谷地 | **当季奇物**（外观池）官方概率公示 JSON：期次 / 类型 / 起止，写 `seasonal_curios[]`（独立管线 `src/curios/`） |
| `silverpalace-site` | L0 | 白银之城 | 官网公告接口（`silverpalace.cn/server/index.php/home/news_list?lang=zh-cn&type=events`）：限时剧目（角色池，如「蝼蚁的复仇」→ 灰姑娘）/ 限时独白（动机池，非角色，按武器池口径丢弃），附基础/综合概率与保底次数 |
| `planet-cms-news` | L0 | 星布谷地 | **官网资讯**（`content_v2_user/app/26702175a73c4f67/getContentList?iChanId=1262`，发布时间取 `dtStartTime`）→ `feed.news`，补齐 B 站官号没转的「同人周边指引」「旅行季卡说明」等公告（45 天窗口） |
| `silverpalace-site-news` | L0 | 白银之城 | **官网资讯**（`/home/news_list` 的 announcements / news / events 三分区）→ `feed.news`，与官号动态按标题+日期去重（同日同名、7 天内同名、10 分钟内近重复） |
| `bili-dynamics-curios` | L0 | 白银之城 | B 站官号正文里的「拾星入夜」有限外观奖池（10 枚珍宝彩蛋、抽满拿全）→ `seasonal_curios[]`，与角色卡池并列但独立 |

失败与降级：

- 单个信源失败 → 自动回落到 `data/source-cache/`（运行时缓存，不入库）并写日志；不会中断其它源。
- **B 站动态整体抓取失败**（风控/接口变更）→ 仍会用「库存 + 其它信源」继续重建站点，`health.json` 记 `stale` 并让 CI 红灯，而不是整站停更。
- 测试用的信源快照固定在 `data/fixtures/sources/`，与运行时缓存分离，避免每日抓取把断言数据覆盖掉。

### 2026-11-26 三次改造（多信源加固，全自动）

- **角色字典自动扩写**：每轮抓取把各源 `roster()`（ntegude 46 条、异环官网、PRTS 等）合并写回 `data/char-names.json`，人工只需校正冲突名/别名；新增/补齐条数写进 `health.banner_dict`。
- **异环官网适配器**（`nte-site`，L0）：解析官网公告里的「限定棋盘 + 限定 S 级角色 + 开放时间」，用同篇「更新维护时间」把「版本更新后」锚成绝对时刻；同时提供角色名单。
- **ntegude 历史卡池**（`nte-history`，L3）：解析历史卡池页面（版本/阶段/角色/起止），只作历史与校验兜底，`note` 标注「非当期」。
- **绝区零 B 站解析**（`bili-dynamics` 新增 `zzz` 分支）：版本动态里的「限定 S 级代理人 A & B」产出角色（无时间），由 resolver 新规则「无时间候选按角色交集并入已有时段池」合并到 Akasha 日历池，置信度 low → high。
  - 2026-12-02 补丁：3.4 版本起官方换成「**限时频段**」公告（`限定S级代理人[挽昼(燎源·锋御)]、[知更鸟(以太·防护)]的调频获取概率…`，并自带 `~ 2027/01/12 14:59`），旧正则只认「「A」&「B」现已加入调频」，**整条公告解析出 0 个候选** → 当期池只剩 Akasha 单源；Akasha 给的新代理人又不在字典里 → 整池被判「无 UP 角色」丢弃 → 页面停在上一期。现已支持新句式（并排除「特别访客」这类白送角色的活动公告）。
  - 同期加固：社区源（L2/L3）角色名全部不在字典时，不再整池丢弃，而是「结构清洗后保留 + 强制 low + 告警」，配合 `data/char-names.json` 补录即可回到 high。
- **同名跨源合并加固**：同名池在不同信源给出不同时段时，取「公告发布更新」的那条；但**同源**同名（绝区零上下半、原神双池）绝不合并；无时间候选不参与同名合并，只能靠角色交集归位。
- **信源健康自检**：每轮与上一轮对比各源候选数，归零或骤降 >70% 写 `banner_warnings`（Actions 摘要可见），无需人工盯。
- **调度时钟自检**（2026-12-02）：`utils/clock.ts` 把「GitHub 实际注册的 cron + 真实触发时刻 + 与排期的偏移」写进 `health.trigger`，偏移 >90 分钟在日志里 WARN；工作流另加「触发自检」步骤输出 `github.event.schedule`，专治「cron 写的 09:30、实际 17:00 才跑」这类时区事故。
- **新增 `skill/`**：`skill/SKILL.md` 是给运维人员与 AI agent 的「定期手动维护」作业指导（体检 → 校正手写信源 → 提交验证 → 故障速查 → 红线）。

### 2026-12-06 鸣潮 3.8「第二期」当期池整批消失（已修复）

- **现象**：12-03 10:00 第二期开池后，鸣潮卡片只剩 3.7 / 3.8 第一期两张「已结束」，当期池与「当期推荐」全空（`current_up_characters: []`）。
- **根因一（解析层）**：鸣潮正文用 `<br data-eva3-scoped="">`，而 `stripHtml` 只认 `<br>` / `<br/>`，**整篇被并成一行**；「池名 ↔ 就近 5 星共鸣者」的行内启发式于是把同一篇里所有池子都配成第一个角色（3.5 的「斟雨祝荷风」被写成「秧秧·玄翎」）， resolver 再按「同期 + 角色有交集」把两个池合并成一个，历史池直接少一张。
- **根因二（数据层）**：第二期官方只发了 B 站正文——`[角色/武器活动唤取・第二期] [牵翎祈万声]、[斟雨祝荷风]、[雪色所映千般未来]角色活动唤取 … 活动时间：2026年12月3日10:00 ~ 2026年12月21日11:59`。**有池名、有时间、没有角色名**，被 `visiblePools` 的「无 UP 角色」守卫整批丢弃，页面停在上一期。
- **修复**：
  1. `stripHtml` 的 br 正则改成 `<br\b[^>]*>`（带属性的 br 也断行），行内配对恢复正确；
  2. 新增「同名池复刻回溯」：角色池缺角色时，从本批次里同名池（该池首次上线的版本说明）继承 UP 角色，只补角色、不改期次，置信度压到 `low` 并写 note/warning（页面显示「待核实」）；原神「活动祈愿」、绝区零「代理人调频」这类**类型名**跨期角色不同，`GENERIC_POOL_NAME_RE` 明确排除，绝不回溯；
  3. `kuro-site` 展开的公告数 5 → 8：复刻池的原始公告常在 5 篇之外（3.8 第二期 → 3.5 / 3.3 版本说明）。
- **回归**：`tests/pools.test.ts`（回溯 / 类型名不回溯 / 跨年同名不拼假窗口）、`tests/sources-mixed.test.ts`（`<br data-*>` 断行 + 同篇多池角色配对）。
- **残留限制**：回溯依赖「同名池的历史期次仍在本轮解析范围内」（当前 8 篇公告 ≈ 9 个版本）。更早的复刻池（如 3.8 第一期的「倦客不知身近远」，原池在 3.0 及以前）仍会因缺角色被守卫丢掉，health 里会有 `丢弃无 UP 角色的卡池` 告警，人工补录方向是继续扩 `MAX_ARTICLES` 或把该池名补进字典。

## 多信源交叉验证（B 站官号之外）

B 站官号是主信源，但**不是唯一信源**：官号会漏发（只发 PV 不发版本公告）、会晚发、措辞也可能和其它官方渠道不一致。
`scripts/crosscheck.ts` 把登记的权威信源抓下来，和 `docs/feed.json` 逐字段比对，输出 `data/crosscheck.json`。

```bash
npm run verify:facts                  # 在线抓取全部登记源，写 data/crosscheck.json
npx tsx scripts/crosscheck.ts --offline   # 只用 data/fixtures/sources 的裁剪快照（无网可跑，测试同源）
npx tsx scripts/crosscheck.ts --strict    # 有 conflict 时退出码 1（默认只报告不阻断）
npx tsx scripts/crosscheck.ts --game petitplanet
```

### 登记的信源

| 信源 id | tier | 覆盖 | 入口（机器可读） | 能核验什么 | 备注 |
|---|---|---|---|---|---|
| `planet-cms` | L0 官方一手 | 星布谷地 | `act-api-takumi-static.mihoyo.com/content_v2_user/app/26702175a73c4f67/getContentList?iChanId=1262…` | 上线/定档日、最新公告时间 | 官网前端自己调的 CMS 接口：JSON、无签名、无登录；`iChanId` 1262 全站 / 1264 公告 / 1265 资讯 / 1263 活动 |
| `planet-hoyo` | L0 官方（海外） | 星布谷地 | `planet.hoyoverse.com/zh-cn/` 的 `<title>` / `og:description` | 下个版本档期、公测口径 | SPA，但 title/og 是服务端渲染；**版本档期只在海外站标题里**，B 站官号当天没发 |
| `appstore-cn` | L1 官方分发 | 星布谷地 | `itunes.apple.com/lookup?id=6776623426&country=cn` | 上架日（14 天容差）、评分、版本号、发行主体 | `sellerName` = Shanghai miHoYo YingTie Technology（米哈游） |
| `bwiki-xbgd` | L2 社区结构化 | 星布谷地 | `wiki.biligame.com/xbgd/api.php?action=query&list=recentchanges…` | 词条活跃度（不计入新鲜度） | 只有 `/xbgd/api.php` 可用，其它入口 301 回全站壳 |
| `gamersky-xbgd` | L3 二手垂媒 | 星布谷地 | `gamersky.com/z/xbgd/` 列表页 | 上线日旁证、稿件时间线 | URL 含 `YYYYMM` 可做时间锚；`/rss/` 是 403 |
| `yystv-rss` | L3 二手垂媒 | 星布谷地 | `yystv.cn/rss/feed` | 是否有更晚的报道 | 全站 RSS，按游戏名/别名过滤 |
| `sp-site` | L0 官方一手 | 白银之城 | `silverpalace.cn/zh-cn/entrance` 的 `<title>` / `og:title` | 公测档期 | SSR 页标题直接写「全球公测定档 12 月 14 日」，`strict: true`；canonical 为 `silverpalace.leyuansu.com` |
| `sp-appstore` | L1 官方分发 | 白银之城 | `itunes.apple.com/lookup?id=6758292180&country=cn` | 上架日（14 天容差）、评分、版本号、发行主体 | `sellerName` = Shanghai Happy Element World（乐元素） |
| `sp-bwiki` | L2 社区结构化 | 白银之城 | `wiki.biligame.com/byzc/api.php?action=query&list=recentchanges…` | 词条活跃度（不计入新鲜度） | 官方 WIKI 平台，开服当天就有编辑；游民星空 `/z/byzc/`、`/z/silverpalace/` 均 404 未登记 |

**实测不可自动化、只作人工参考**：微博（`m.weibo.cn` 接口要登录 cookie）、好游快爆（`/search/` 403 WAF）、萌娘百科（Cloudflare 挑战）、B 站游戏中心（无公开 JSON，纯 CSR）、Google Play（包名未上架）。

### 裁决口径

| 状态 | 含义 |
|---|---|
| `agree` | 至少一个信源与 feed 一致（上线日按各自容差比：官网/海外站 1 天，App Store 上架日 14 天） |
| `conflict` | 严格源（登记了 `strict` 的官网类信源）与 feed 不一致——不被「大容差源」掩盖，只看严格源 |
| `feed_behind` | 信源比我们新：官方已公布下个版本档期 / 有更晚的稿件。**提示，不是错误** |
| `unverifiable` | feed 侧没有可比的值（如 `release.date = null`） |
| `source_missing` | 该源没有给出可解析的事实（解析不到就认输，不猜） |

设计约束（与卡池信源的区别）：`apps/crawler/src/sources/registry.ts` 里的适配器产出**卡池候选**，参与 resolver 合并；
交叉验证不写 feed，只产出一份可审计的对照报告，`conflict` 时由人决定改配置还是改解析。

### 2026-12-04 首次跑（星布谷地）

- 上线日：官网 CMS `2026-12-04`（公测定档 PV）、海外站 `2026-12-04`（og:description）、App Store `2026-11-30`（预下载上架，容差内）、游民星空 `2026-12-04` → 四源一致，feed 的 `release.date` 正确。
- 下个版本：海外站标题写明「1.0 全新版本『沐雪季：冬日得闲时』12 月 11 日正式开启」，而 B 站官号当天只发公测 PV → 报告给出 `feed_behind`，已在 `config/curation.ts` 补了这条里程碑（版本节点本身仍由动态解析决定，不手写）。
- 资讯新鲜度：官网 CMS 最新公告 12-03 18:21、App Store 12-01、游民星空 12-01，都早于 feed 最新一条 12-04 12:00 → `agree`。

## 2026-12-14 《白银之城》全球公测接入（stage → live + 三源信源）

- **事实核验**：B 站官号 12-14 10:30「公测现已开启」、12-11 预下载；App Store 国区 1.0.2（id `6758292180`，12-10 上架，评分 4.52 / 2672 条）；官网 SSR 标题「全球公测定档 12 月 14 日」；11:00（UTC+8）开服。
- **配置**：`config/games.ts` 的 `stage` 由 `prelaunch` 改为 `live`、`download` 开放官方下载、`release.date` 定为 `2026-12-14T11:00:00+08:00`；`config/curation.ts` 换成公测口径（开服 / 创作者激励 12-14~01-25 / 开城之夜无人机天幕秀）。
- **新信源（均为 L0 一手）**：
  1. `silverpalace-site`：官网公告接口 `silverpalace.cn/server/index.php/home/news_list?lang=zh-cn&type=events`（base 来自 Nuxt runtimeConfig `public.apiBase`，原先前端 `/home/*` 找不到就是因为漏了这段）。解析「限时剧目」（角色池，如「蝼蚁的复仇」→ 限定 5★ 灰姑娘）与「限时独白」（动机池），并把「基础 0.4% / 综合 1.4% / 至多 100 次破幕」等概率口径写进 `note` / `evidence`。
  2. `bili-dynamics-curios`：B 站官号正文里的「拾星入夜」有限外观奖池（10 枚珍宝彩蛋、抽满 10 次拿全）→ `seasonal_curios[]`，与角色卡池并列但独立；前端块标题统一为中性「外观奖池」。
- **交叉验证**：登记 `sp-site`（L0，`strict`）/ `sp-appstore`（L1）/ `sp-bwiki`（L2），`yystv-rss` 覆盖游戏加白银之城。首跑 release 三源一致、`conflicts=0`。同时修掉 `scripts/crosscheck.ts` 的老毛病：**多游戏共享一个源（全站 RSS / 垂媒列表）时按「源 × 游戏」各解析一次**，否则白银之城会用星布谷地的别名过滤成 0 条、并把「无该源数据」串到别的游戏上。
- **口径**：白银之城有三套抽取——角色「限时剧目」、动机「限时独白」、外观「拾星入夜」。动机是道具不是角色，按**武器池先例**不进 `up_banners` / `current_up_characters`（health 里会留一行「丢弃无 UP 角色的卡池: 她心、炉芯」）。
- **已知限制**：`data/char-names.json` 目前只收了「灰姑娘」1 条，字典 <8 条会强制降置信度 → 卡片上该池显示「待核实」；补到 8 条（或接一个 roster 源）即回 `high`。
- **测试**：`npm test` 239 用例全绿；`npm run verify:facts` 0 conflict；`data/health.json` 的 `banner_sources` 里 `silverpalace-site`（2 候选）、`curio_sources` 里 `bili-dynamics-curios`（1 候选）均有数。

## 2026-12-14 晚：官网资讯源（消掉 feed_behind）+ 全站资讯体检

**官网资讯源**（`apps/crawler/src/sources/news/`，与卡池信源、外观奖池信源并列；产物落 `data/external-news.json`，离线重建读它）：

| 源 id | 覆盖 | 入口 | 窗口 |
|---|---|---|---|
| `planet-cms-news` | 星布谷地 | 米哈游 CMS `getContentList?iChanId=1262`（与交叉验证 `planet-cms` 同源） | 45 天（= B 站抓取窗口） |
| `silverpalace-site-news` | 白银之城 | 官网 `/home/news_list` 的 announcements / news / events 三分区 | 45 天 |

- **时间口径**：星布谷地用 `dtStartTime`（上线时刻），不用 `dtCreateTime`——实测「公测PV」create 12-02 21:26 / start 12-04 09:00（B 站 12-04 09:00:01），用 create 会把同一件事显示成相差两天的两条。
- **去重**（`mergeExternalNews`）：同游戏同东八区日历日 → 归一化标题相同，或短标题（≥6 字、长度比 ≥0.6）被包含；跨天但相差 ≤7 天 → 标题完全相同（官网「她心、炉芯」限时独白开场 12-14 vs 官号预告 12-12）；归一化会剥掉话题标签、emoji、标点与**游戏名**（官网「版本日历」= 官号「《白银之城》版本日历」）。
- **B 站自身近重复**（`dedupeNearDuplicateNews`）：同游戏 + 同类型 + 同标题 + 相隔 ≤10 分钟 + 摘要 Jaccard ≥0.45。实测清掉 12 条（多为「转发抽奖」二次转发、白银之城「预下载开启」1 分 48 秒连发两条）；「异环」视频+动态同标题但 Jaccard 0.35 且类型不同，保留。
- **标题质量**：长公告首行是称呼（「各位亲爱的指挥官：」「亲爱的管理员：」）时，标题跳到下一行正文（`extract/opus.ts` 的 `titleFromText`）；碧蓝航线 9 条泛化标题归零。
- **效果**：星布谷地 23 条、白银之城 13 条官网资讯入 feed，合并新增 24 条、去重丢弃 24 条；`verify:facts` 的 `feed_behind` 由 1 变 0（此前 `planet-cms` 12-11 16:34 的「同人周边运行指引」B 站官号没转）。

**全站资讯体检**（`npm run audit:news` → `scripts/audit-news.mjs`，只读产物、不联网，报告写 `data/audit-news.json`）：

- 覆盖 13 款游戏 / 500 条资讯 + 卡池 / 外观奖池 / 活动 / 版本字段：空标题、坏链接、坏时间/未来时间、HTML 残留、乱码、标题即链接、跨游戏误挂、官网条目挂错游戏或域名不符、同日重复、跨天同题、泛化标题、卡池无 UP 角色、起止颠倒、状态与时间不符、`current_up_characters` 与卡池不一致、live 却无下载、超 7 天无更新、官网条目丢失…
- **本轮结果（2026-12-14 22:20）**：`high=0`、`med=3`、`low=36`、`dup_ids=0`。
  - `med` 3 条均已人工核对，属正常：因缘精灵处于预约期、最新资讯停在 11-27 的幸福测试；蔚蓝档案同日两条「档案启封」是不同角色（兰舞 / 铃美）；异环「1.6版本前瞻特别节目回顾」是 20:05 视频 + 20:06 动态，内容不同。
  - `low` 36 条：27 条跨天同题（连载栏目：明日方舟四格漫画、蔚蓝档案档案启封、碧蓝航线维护公告、异环回顾…）、9 条卡池置信度 low（单源/待核实：明日方舟常驻寻访 ×3、星铁其二、鸣潮 4 条、蓝色星原 1 条）。
  - 已修的真问题：白银之城「预下载开启」重复（近重复去重）、碧蓝航线 9 条泛化标题、星布谷地官网资讯滞后（`feed_behind`）、官网条目时间口径（`dtStartTime`）。

## 2026-12-23 故障复盘：B 站 Cookie 过期 7 天 + CI 时间炸弹红灯

**现象**：12-22、12-23 的 Actions 连续红灯（卡在「离线回归测试」）；更早的 12-15 ~ 12-21 每天运行虽然显示绿色并照常提交，但站点数据早已停滞。

**根因 1：`BILIBILI_COOKIE` 过期（12-15 起）**
- 12-15 00:07 那次运行开始，`health.status` 就是 `stale`、`failed_games` 全部 13 款、`endpoint_check` 全 false，`store.json` 一直停在 1659 条。
- B 站行为：Cookie 失效后 `nav` 返回 `code=-101 账号未登录`（但 `data.wbi_img` 仍然返回），动态接口对匿名请求返回 `code=0` + 空 `items`（不是报错）。旧客户端在 `refreshWbi` 里按 `res.code !== 0` 直接抛「获取 WBI key 失败: -101」，13 个号逐一轮询失败，日志里完全看不出是 Cookie 问题。
- 影响面：13 款游戏的官号资讯与卡池公告全部停在 12-14（只有官网资讯源覆盖的星布谷地/白银之城靠官网接口继续更新）；旧期次卡池/活动状态停摆，`verify:facts` 也会误报 `source_missing`。

**根因 2：回归测试里的「时间炸弹」（12-22 起 CI 红灯）**
- `tests/regression.test.ts` 的 `HSR buildBanners 只返回未结束期次，且角色完整` 调 `buildBanners('hsr', items)` 没传 `now`，用的是真实时钟。HSR 4.7 期结束时间是 `2026-12-22T15:00:00+08:00`，过了这一刻 4.7 被判「已结束」→ 断言 `不应显示已结束期次` 失败 → 整个 `npm test` 失败、后续抓取/构建/提交全部跳过（两天没有新 commit）。

**修复（本次提交）**
1. **冻结时间**：该用例改为 `buildBanners('hsr', items, HSR_BANNER_NOW=2026-12-01)`；README 明确「对时间敏感的断言必须传固定 now」。
2. **Cookie 失效可识别**：`BiliClient.refreshWbi` 只要有 `wbi_img` 就继续（不再因 `-101` 抛错），并记录 `isLogin`；新增 `checkLogin()`。`getDynamicFeed` 遇到「未登录 + 空列表」直接抛明确错误「B 站 Cookie 已失效或未登录…请更新 BILIBILI_COOKIE」（不再空转 3 个变体）。
3. **入口前置判定**：`runOnce` 先 `checkLogin`，失效则跳过 13 个官号的空抓取，直接走「库存 + 多信源」重建，并把原因写进 `health.reason` / `banner_warnings`；`health.bili_login=false` 便于机器判断。
4. **不再绿色掩盖 stale**：工作流末尾新增「健康检查（stale 即红灯）」步骤（`if: always()`，在提交之后），`health.status==='stale'` 时打 `::error::` 并 `exit 1`；摘要步骤也打印 `bili_login` 与 `reason`。
5. **自助诊断**：新增 `npm run doctor:bili`（`scripts/doctor-bili.ts`）：打印 Cookie 是否设置、`isLogin`/账号名、动态接口抽样条数，并在失效时给出更新步骤；新增 4 条离线回归用例 `tests/bili-client.test.ts`（用桩 fetch 覆盖 -101 / 空列表 / 正常 / 无 wbi_img）。

**恢复数据需要的人工步骤**：重新登录 B 站 → 更新 GitHub Secret `BILIBILI_COOKIE` 与本地 `.env` → `npm run doctor:bili` 确认 `isLogin=true` → Actions 手动 Run workflow。

**2026-12-23 23:35 云端恢复后的加固**：Actions 手动触发首跑全绿（health `ok` / `bili_login: true` / 0 失败 / 新 commit `d2b5d01`），但日志里 `planet-cms-news` 出现一次 `fetch failed` 就被归零（旧实现：单页失败整份丢弃、无缓存时返回 `[]` 且 `news_sources.ok` 仍为 true）。已加：每页 3 次重试（1s/2s 退避）、后续页/部分分区失败保留已取到的条目、抓取失败且无缓存时显式抛错让 `news_sources.ok=false`；测试同步更新。

**2026-12-23 23:10 已用新 Cookie 本地恢复**：`doctor:bili` 显示 `isLogin=true`（账号 山窗稳当）；`crawl:once` 抓取 13 款 532 条动态、入库 319 条（store 1659 → 1978，`bili_login: true`、`status: ok`），各游戏资讯回到 12-23、卡池/活动状态刷新；`verify:facts` 0 冲突 0 落后。恢复时顺带修了 `feed.news` 的全局 500 条截断：一次性补 319 条把只有旧资讯的因缘精灵挤出 feed（卡片无消息），现改为「每游戏保底最近 5 条 + 其余按时间倒序补齐」，`audit:news` 也同步识别「500 条上限截断」不再误报；新增 `tests/feed-news.test.ts`（总用例 267）。

## 2026-12-27 版本行纠错（当前版本 / 下个节点 / 距离更新）

用户反馈部分游戏卡片的第一行信息有误（原神显示「下个节点：「暖冬欢趣乐园游」版本」「距离更新 2 天」）。核实后是 3 组问题：

- **活动/演出/装扮名被当成版本**：`feed.ts` 的 `findReleaseStatements` 只用黑名单测名字、不测整句，于是原神 12-28 活动「暖冬欢趣乐园游」、明日方舟快闪「玲珑心愿」、终末地演出「镌宇留声」、蓝色星原奇波装扮「星云伊欧·宵火巡游」都被当作版本；`collectVersions` 同样缺上下文过滤。**修复**：整句/名称双层黑名单（活动、快闪、演出、庆典、纪念、装扮、时装、卡池、复刻、前瞻节目…），非数字版本名必须被官方以「版本」相称（或被正式版本名收录）。
- **版本开始时间锚到前瞻/PV 日期**：旧逻辑取「最早带日期的版本语句」并回退话题首发，原神 7.3 被锚成 12-04（实际 12-16 版本更新），绝区零 3.5 把 12-30 前瞻节目当上线日。**修复**：只认 ① 官方「X版本将于…上线/更新」公告 ② 同期卡池开池时间 ③ 新游首个版本用游戏上线日；不再用前瞻/PV/话题日期兜底。
- **卡池天数回填成「距离更新」**：`resolver.ts` 在版本日期缺失时把 `next_node` 的 `nodeDays` 写进 `days_to_next_version`，导致「暂未公布」仍显示「距离更新 37 天」。**修复**：新增 `days_to_next_node`（与 `next_node_at` 同源）；`days_to_next_version` 只在 `next_version_at` 存在时输出；卡片第三格按目标显示「距离更新 / 距下期卡池 / 距卡池开启 / 距卡池结束」，版本已公布但日期未公布时显示「时间待公布」。

重建后（`docs/feed.json` 2026-12-27）各游戏三格示例：原神 `7.3版本「她所眷爱的世界」` / `本期卡池结束（活动祈愿）` / `距卡池结束 9 天`；星铁 `4.8版本「来自胶卷的旅客」` / `5.0版本` / `距离更新 时间待公布`；明日方舟 `版本资讯更新中` / `本期卡池结束（常驻标准寻访）` / `距卡池结束 4 天`；终末地 `「穿越甚大蘑境与你相逢」版本` / `2.0版本` / `距离更新 时间待公布`。完整 13 款对照与回归用例见 `tests/version-row.test.ts`。

## 2026-12-24 前端重构：纸 · 墨 · 朱（Paper / Ink / Vermilion）主题

**视觉主题（第一版「夜航星图」被否后，当天改为「纸 · 墨 · 朱」）**：暖纸底 `#f1ece2` + 纸面白卡片 `#fbf8f1` + 墨色文字 `#1c1b18`，只留一个朱砂主强调 `#b7412a`，状态色用松绿 `#2f6a56` / 赭石 `#9a6a1c`。
- 去掉全部紫蓝霓虹渐变、极光光斑、玻璃拟态模糊、渐变文字与彩色辉光；卡片改纸面细边 + 极轻投影，顶部只留 54px 朱砂短线 + 1px 纸边，悬停上浮 2px。
- 标题与游戏名改用宋体/Noto Serif CJK（`--font-display`），统计数字用旧式衬线数字（`--font-num`），正文仍是系统无衬线；Hero 右侧统计从玻璃盒改为四条细线分隔的「索引」排版；厂商标签从发光胶囊改为纸边分段控件（选中=墨底纸字）；搜索框、状态标签、角色 chip 一律改 3–8px 小圆角 + 细边框。
- 全部设计令牌在 `apps/web/src/style.css` 的 `:root`，并保留旧变量名 `--bg / --fg / --primary / --border …`（映射到新纸墨色），`ApiDocs.vue` 等旧组件不用改结构就能跟随；`ApiDocs.vue` 只把 4 处硬编码色（页面顶光、顶栏底、表格悬停、警告色）换成纸墨值。
- 图标同步重绘为墨色圆角方块 + 纸白四芒星 + 朱砂轨道环；`index.html` 的 `color-scheme` 改 `light`、`theme-color` 改 `#f1ece2`；`site.webmanifest` 同理。


**界面结构**（`apps/web/src/App.vue`）：
- 顶栏：品牌标（新图标）+ 「二游资讯 / Anime Game Atlas」+ API 文档 / RSS 入口；
- Hero：大标题 + 一句话简介 + 数据时间标签 + 四格统计（收录游戏 / 覆盖厂商 / 官方影像 / 资讯条目）；
- 控制栏：厂商标签（新增「全部」标签）+ 搜索框（按 `/` 聚焦，跨游戏匹配游戏名 / UP 角色 / 卡池名 / 活动 / 资讯标题，`Esc` 清空；搜索结果面板头显示「搜索「关键词」」）；
- 卡片网格：`auto-fill minmax(590px, 1fr)`（单游戏厂商限宽 900px 居中），移动端单列；每张卡片含 版本身份 / 三项统计 / 前瞻 / 官方影像（主图 + 缩略图切换）/ 版本内容 / 限定卡池 / 协定卡池 / 外观奖池 / 当前活动 / 角色生日 / 最新动态 / 页脚信源入口；
- 弹层：视频播放（16:9 墨色播放器弹层）、信源列表、API 文档；加载 / 错误 / 空状态、`prefers-reduced-motion` 均已覆盖。

**改动文件**：`apps/web/src/style.css`（整份重写）、`App.vue`（重构模板 + 全部/搜索逻辑）、`GameCard.vue`（新卡片模板，逻辑不变）、`index.html`（标题 / 描述 / theme-color / 图标引用）、`public/site.webmanifest`、`public/favicon.svg` 重绘 + 4 个 PNG 重生成、`ApiDocs.vue` 适配纸墨色；`SmartImage.vue` 改为**站内相对路径优先**（同源秒开，缺图再回退 jsDelivr / GitHub Pages，2026-12-24 顺手修，局域网预览与线上都受益）。

**官方影像区块（2026-12-27 三次调整：横向滑轨 → 一行 5 封面 → 左播放器 + 右竖排队列）**：
- 数量从「每款最多 4 条」提到 **10 条**（`App.vue` 的 `mediaFor` 与 `GameCard.vue` 的 `mediaList` 各 `slice(0, 10)`）；
- 最终版式：**左侧内嵌播放器 + 右侧竖排队列**。左侧默认显示第一个视频的封面（大图 + 居中播放按钮 + 「点击播放」），**点封面直接在左侧用 iframe 播放**；播放后标题下方展示类型 / 日期 / 时长 / 标题与两行简介（`media-desc`）；
- 右侧队列一竖列（最多 10 条）：每条 = 封面（108px 宽，左上角序号，当前项带播放角标）+ 两行标题 + 类型/日期/时长；**点哪条左侧就切到哪条并自动播放**；队列高度与左侧播放器齐平（左侧撑高、队列内部 `overflow-y:auto` 竖向滚动，约 3.5–5 条可见，可滚到第 10 条）；移动端自动改为上下堆叠（队列 `max-height:340px` 内部滚动）；
- **修复封面空白**：旧缩略图用 `background-image: url(poster_url)`（B 站 CDN 按 Referer 拦截 → 403），现在每张封面都走 `SmartImage`（`<img referrerpolicy="no-referrer">` + 站内图优先 → 站点主地址 → 兼容回退），实测 10 张封面全部加载；
- 素材区统一给 `media-card` / `queue-item` 等小圆角 + 纸边，与纸墨主题一致；视频弹层仍保留（当前入口已改为左侧内嵌播放）。

## 2026-12-23 深夜：限定卡池角色纠错（原神 / 星铁 / 鸣潮 / 蔚蓝档案 / 碧蓝航线）

**症状**：站点上部分游戏当期「限定卡池」角色不对或整块缺失（用户先发现原神 `current_up_characters: []`、只挂 7.2 旧池）。逐游戏对照官方公告后定位到 5 组解析问题：

| 游戏 | 问题 | 根因 | 修复 |
|---|---|---|---|
| 原神 | 7.3 活动祈愿整池缺失（`丢弃无起止时间的卡池: 7.3 活动祈愿`） | 7.3 公告把时间写成 `2026/12/16 7.3版本更新后 ~ 2027/01/05 17:59`（起点无 HH:MM），旧 `GENSHIN_TIME_RANGE_RE` 匹配不上 → start/end 全空被 visiblePools 丢弃 | 新增 `GENSHIN_TIME_RANGE_UPDATE_RE`：起点只给日期 → `start_at=null`（不编造钟点），`end_at` 照常解析；结果 `7.3 活动祈愿 → 安娜丝塔夏、达妮卡` high |
| 星穹铁道 | 4.8 其一：联动池缺 `耀嘉音`、`艾莲`池结束时间错成 `01-13`；返场池 `知更鸟•晴歌` 混入了光锥名 `你将起身歌唱` | ① 版式 A 取 160 字窗口吞进下一段「跃迁时间为」→ 取错 end；② 一个「限定5星角色」后连跟多个「」只抓第一个；③ akasha 标题把光锥名当角色合并进 L0；④ hsr 切片上限写死 2 | 窗口止于下一锚点；多角色捕获（上限按 hsr=3）；akasha 仅 hsr「全员像角色且偶数段」前后各半切开；结果 `艾莲、耀嘉音`(→02-01 03:59) 与 `知更鸟•晴歌`(→01-13 11:59) 两池 high |
| 鸣潮 | 4.0 联动池 `梦 行于月畔`(露西)、`怒 烬中重燃`(丽贝卡) 解析不到 | `scanKuroTokens` 只认 `角色活动唤取 / 武器活动唤取 / 忆旅唤取`，4.0 新增 `角色联动唤取 / 武器联动唤取` 后缀 | 后缀与单池/列表正则补联动唤取；两池进入进行中（→2027-02-01 11:59） |
| 蔚蓝档案 | 12-17 的 4 个限时招募全部缺失、`current_up_characters: []` | B 站 12-11 只有一条「名单长文」（无招募时间/成员），旧 `parseBlueArchiveText` 要求「招募时间 … ~ …」→ 0 候选；官网每篇【预告】才有完整句式 | 新增官方站 L0 适配器 `bluearchive-site`（`bluearchive-cn.com/api/news/list?pageIndex=1&pageNum=30&type=1`，3 次重试 + 缓存），复用 `parseBlueArchiveText`：正义的伙伴啊→玲纱、活力的天使啊→铃美（限定）、京极皋月绝不放弃→皋月、元宫千明决不错过→千明（复刻），均 12-17 14:00 ~ 12-31 13:59 high |
| 碧蓝航线 | 活动建造池整池被丢（`UP 角色 3 人超过上限 2`） | EN 12-16 活动建造池 3 艘概率提升（Normandie / GeorgesLeygues / Cassard），`UP_LIMITS.azurlane=2` 过低 | `UP_LIMITS.azurlane` 2 → 4；三艘进进行中池 |

- **角色字典**同时补齐：原神 安娜丝塔夏/达妮卡，星铁 知更鸟•晴歌/艾莲/耀嘉音，鸣潮 安娜/露希尔/露西/丽贝卡，蔚蓝档案 玲纱/铃美/皋月/千明，终末地 洛茜，蓝色星原 源千代，碧蓝航线 Normandie/GeorgesLeygues/Cassard。
- **核对无问题**：绝区零 3.4 `挽昼、知更鸟`（→2027-01-12）；明日方舟当前 常驻标准寻访 200 期 `维多利亚、阿斯卡纶`（→12-31）；终末地 `重构寻访1 洛茜`；异环 1.6 限定棋盘 `流形理论 妮夏` / `生命线 伊洛伊`；蓝色星原 `胧月绮影 源千代`（→01-05）；白银之城 `蝼蚁的复仇 灰姑娘`（→01-04）。
- **仍未覆盖（如实留白，不猜）**：① 明日方舟 PRTS「限时寻访/中坚」未接入（当前没有进行中的限定寻访，12-24 04:00 的【跨年欢庆·中坚】与 01-01 的【跨年欢庆·同心】上线后需要另接）；② 鸣潮 4.0 还有两个复刻角色池 `飞星自春天启航`、`纵使星光于无穷远`，只有总览贴列了池名、B 站/官网均无对应 5★ 角色说明，按「无 UP 角色」守卫丢弃；③ 蔚蓝档案官网预告「维护结束后」起点按当日 14:00 近似（沿用既有口径，实际开服 18:00 左右）；④ 蓝色星原字典仅 4 条（<8）→ 池置信度仍为 `low`（角色正确）。
- **回归测试**：`tests/banner-fixes.test.ts`（6 例，嵌入真实公告正文 + 官网 fixture `data/fixtures/sources/bluearchive-site-news.json`）；`npm test` 共 273 例全绿。

## 部署到其他静态托管（帽子云 / Cloudflare Pages / Vercel 等）

本项目是**纯静态站点**：构建产物在 `docs/`，没有 Node 服务、没有运行时环境变量。

> **默认线上是 Cloudflare Workers（见下方「Cloudflare Workers（静态资源）」）；GitHub Pages 仅作备用/历史。**
> 本节与 `netlify.toml` 仅作备用平台的部署参考：API 与图片跟站点同源（`/api/v1/`、`/img/`），生成物默认是根相对地址，换平台/换域名无需重建。

| 配置项 | 建议值 | 说明 |
|---|---|---|
| 根目录 | `/`（仓库根，或留空） | 构建需要根 `package.json` 与 `vite.config.ts` |
| 构建类型 | 静态站点 / Buildpack（Node） | 仓库内**没有 Dockerfile**；若平台强制 Docker，见下方说明 |
| 构建命令 | `npm ci && npm run build` | `build` = `sync:public` + `web:build`，会把 `docs/img`、`docs/api` 同步回 `public/` 再构建 |
| 发布/输出目录 | `docs` | vite `outDir` 固定为 `../../docs`（相对 `apps/web`） |
| 启动命令 | 不填 | 静态站点无进程；若平台强制要求，用 `npx --yes serve docs -l $PORT --single` |
| 构建环境变量 | `NODE_VERSION=22`、`NPM_CONFIG_PRODUCTION=false`、`TZ=Asia/Shanghai` | 前两个保证 Node 版本与 devDependencies 安装；`TZ` 保证构建期时间一致 |
| 运行时环境变量 | 无 | 站点运行时只读取相对路径的 `feed.json` / `api/v1/*` |

> ⚠️ 除 Cloudflare Workers 的视频 Worker（`BILIBILI_COOKIE` 仅用于视频解析，见「视频播放」一节）外，其他静态平台不要配置 `BILIBILI_COOKIE`：抓取仍由 GitHub Actions 负责，平台只托管构建产物。
> 若平台无法安装 devDependencies（如强制 `NODE_ENV=production`），把构建命令改成 `npm ci --include=dev && npm run build`。

### Cloudflare Workers（静态资源，默认线上）

2026-12-27 接入 Cloudflare Workers Builds（Worker 名 `gamenewspull`）时，`npx wrangler deploy` 失败：`The assets property in your configuration is missing the required directory property.`
根因：仓库里没有 wrangler 配置，wrangler 进入自动 setup，按 Vite 框架猜测输出目录为 `dist/`（实际构建产物在 `docs/`），生成的 `assets` 只有 `not_found_handling` 没有 `directory`。

现在仓库内置 `wrangler.jsonc`（已提交）：

```jsonc
{
  "name": "gamenewspull",
  "main": "apps/worker/src/index.ts",            // 视频解析/流代理 Worker（/api/bili/*）
  "compatibility_date": "2026-12-17",
  "observability": { "enabled": true, "redact_query_string": true },
  "assets": {
    "directory": "./docs",
    "binding": "ASSETS",
    "run_worker_first": ["/api/bili/*"],         // 只有视频接口走 Worker；/api/v1、/feed.json、/img 仍静态直出
    "not_found_handling": "none"
  }
}
```

- Cloudflare 项目设置：构建命令 `npm run build`，部署命令 `npx wrangler deploy`；**不需要**再填输出目录（由 `wrangler.jsonc` 的 `assets.directory` 决定，平台自动探测的 `dist` 会被忽略）。
- `wrangler` 已固定为 devDependency（`4.177.0`，见 `package.json` / `package-lock.json`），Workers Builds 的 `npm clean-install` 后 `npx wrangler deploy` 直接用它，不再每次现下最新版。
- 本地校验：`npx wrangler deploy --dry-run`（只读 `docs/` 并打包，不发布）；真正发布用 `npm run deploy:cf`（= `npm run build && wrangler deploy`，需先 `npx wrangler login` 或设置 `CLOUDFLARE_API_TOKEN`）。
- 缓存、CORS 与安全头：`apps/web/public/_headers` 会在构建时复制到 `docs/_headers`，Cloudflare 静态资源按它给 `/assets/*` 一年 immutable 长缓存、`/api/v1/*` 与 `/feed.json` 5 分钟短缓存 + `Access-Control-Allow-Origin: *` + `Content-Type: application/json; charset=utf-8`，并附带 `X-Content-Type-Options: nosniff` / `Referrer-Policy` / `X-Frame-Options` / `Permissions-Policy` 等安全头；`/feed.rss` 同为 5 分钟缓存。`netlify.toml` 保留同样的 Netlify 规则作为备用平台配置；GitHub Pages 会忽略 `_headers`（仅备用/历史）。
- 站点纯静态、全相对路径（`base: './'`），同一份 `docs/` 由 Cloudflare Workers 托管（GitHub Pages 仅备用）；API 与图片跟站点同源（`/api/v1/`、`/img/`），默认生成根相对地址，数据生成端设置 `SITE_BASE_URL` 后输出站点绝对地址。抓取仍只由 GitHub Actions 负责；Cloudflare Worker 的 `BILIBILI_COOKIE` Secret 只用于视频解析（见下节「视频播放」）。

### 视频播放（Cloudflare Worker 解析 + 账号 Cookie）

页面「官方影像」左侧播放器改用 **站内 `<video>`** 播放，视频解析与取流由同一个 Cloudflare Worker（`apps/worker/src/index.ts`）完成，不再依赖 B 站 iframe 播放器：

- `GET /api/bili/play?bvid=BV...`：Worker 用 Secret **`BILIBILI_COOKIE`**（站点所有者的 B 站账号 Cookie，**仅存在 Worker 端**，不下发浏览器）调用 B 站 `view` + `playurl`（`fnval=1` → MP4 720p）解析，返回 `{ ok, bvid, cid, aid, title, duration, quality, format, stream, expires_at }`；`stream` 是本站同源 `/api/bili/stream?...` 短时签名链接（HMAC，2 小时有效）。带 Cookie 失败/失效（-101 / -352 / -412 / 无 durl）会自动去掉 Cookie 重试。
- `GET/HEAD /api/bili/stream?...`：校验签名与过期时间（key 由 `BILIBILI_COOKIE` 派生，不泄露 Cookie），带 `Referer: https://www.bilibili.com/` 与浏览器 UA 代理转发 B 站视频流，支持 `Range` / 206；主地址失败依次尝试备用 CDN；响应带 `Cache-Control: public, max-age=3600` 与 CORS。
- 路由：`wrangler.jsonc` 的 `assets.run_worker_first: ["/api/bili/*"]` 只把这两个端点交给 Worker；`/api/v1/*`、`/feed.json`、`/img/*` 仍由静态资源直接服务，缓存/CORS 规则不变。
- 前端：`GameCard.vue` 点封面/右侧队列时先 `fetch('./api/bili/play?bvid=...')` → `<video controls autoplay>`；**Worker 不可用**（本地静态预览 / GitHub Pages / 接口失败）自动回退 B 站官方 iframe 播放器，任何托管环境都能看。
- **设置 Secret（必需，否则只能匿名解析公开视频）**：Cloudflare Dashboard → Workers & Pages → `gamenewspull` → Settings → Variables and Secrets → Add → Secret，名称 `BILIBILI_COOKIE`，值复制仓库 `.env` 里 `BILIBILI_COOKIE=` 后面整段；或用脚本：

```bash
# 需要有效 Cloudflare API Token（Account API Token 也可，需 Workers Scripts:Edit 权限）
export CLOUDFLARE_API_TOKEN=...            # 或写入 ~/.config/cloudflare/api-token
export CLOUDFLARE_ACCOUNT_ID=...           # 或写入 ~/.config/cloudflare/account-id
node scripts/set-cf-secret.mjs --dry-run   # 只校验，不发送
node scripts/set-cf-secret.mjs             # PUT Worker Secret BILIBILI_COOKIE
```

- 本地联调：在仓库根建 `.dev.vars`（已 gitignore）写 `BILIBILI_COOKIE=...`，`npx wrangler dev` 后访问 `http://127.0.0.1:8787/`；Cookie 写进 Secret 后旧签名流链接会失效（预期）。完整接口/安全说明/排障见 [apps/worker/README.md](apps/worker/README.md)。

### 如果平台只支持 Dockerfile

仓库目前没有 Dockerfile。需要时可用多阶段构建（Node 构建 → nginx 托管 `docs/`），
构建上下文保持仓库根，Dockerfile 路径填 `./Dockerfile`。可直接使用：

```dockerfile
FROM node:22-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM nginx:alpine
COPY --from=build /app/docs /usr/share/nginx/html
EXPOSE 80
```

### 换域名 / 设置站点基址

站点同源托管后，默认地址是根相对路径（`/img/…`、`/api/v1/…`），换 workers.dev 子域或自定义域**无需重建数据**。
若需要数据里的绝对地址（例如 RSS 图片、被外部系统保存的链接），在数据生成端设置 `SITE_BASE_URL=https://<新域名>`（GitHub Actions env / 本地）后执行 `npm run feed:rebuild` 并提交。
`*_fallback` 不再是 GitHub Pages 回退：与主地址相同、仅兼容保留；`*_local` 始终是 `img/xxx.jpg`。
