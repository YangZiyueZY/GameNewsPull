# 二游资讯 · 游戏资讯 / 图片 API v1

这是本站 WebUI 的**完整数据出口**：页面上的每一款游戏、版本信息、卡池角色、活动、生日、
官方影像、最新动态，以及页面用到的全部静态图片，都可以通过下面的只读 JSON 端点取到。

- **无需鉴权、无需 Key**：全部是构建时生成的静态 JSON。
- **本站托管于 Cloudflare Workers**：API、图片与站点**同源**，统一从当前站点源（`https://<worker>.<subdomain>.workers.dev` 或自定义域）的 `/api/v1/`、`/img/` 读取；
  不直连 GitHub，也不经过任何第三方 CDN / GitHub 代理。
- **CORS 与缓存**：`_headers` 给 `/api/v1/*`、`/feed.json` 设置 `Access-Control-Allow-Origin: *` 与 `Cache-Control: public, max-age=300`，第三方可直接 fetch。
- 服务端接口、写接口、鉴权：**本期不提供**（决策 q11=A / q12=A）。

> 本文档由构建流程复制到 `docs/api/README.md` 与 `apps/web/public/api/README.md`。
> 源文件是 `plans/api-v1-embedding.md`：`vite build` 会清空 `docs/`，手写进 `docs/` 的文档会丢。

---

## 0. 一分钟接入

```js
// 站点 API 与页面同源：用当前站点源 + /api/v1 拼出基址
const BASE = new URL('/api/v1', location.origin).href;

// ① 先看有哪些游戏、多少个端点
const index = await fetch(BASE + '/index.json').then(r => r.json());

// ② 一款游戏的全部状态（版本、更新时间、卡池角色、活动、生日、预约…）
const { game } = await fetch(BASE + '/games/endfield.json').then(r => r.json());

// ③ 这款游戏的资讯与影像（卡片上的「最新动态 / 官方影像」）
const news  = await fetch(BASE + '/games/endfield/news.json').then(r => r.json());
const media = await fetch(BASE + '/games/endfield/media.json').then(r => r.json());

// ④ 页面用到的全部图片（站点地址 / 兼容回退 / 本地相对路径）
const images = await fetch(BASE + '/images.json').then(r => r.json());
```

## 1. 基址

| 用途 | 地址 |
|---|---|
| API 基址 | 当前站点源 + `/api/v1/`（如 `https://<worker>.<subdomain>.workers.dev/api/v1/`，或自定义域） |
| 图片基址 | 当前站点源 + `/img/` |
| 人类可读站点 | 当前站点源 `/` |
| 数据与图片托管 | Cloudflare Workers 静态资源（`wrangler.jsonc` 的 `assets.directory = ./docs`） |

**基址来源与优先级**：

1. 未设置 `SITE_BASE_URL`（默认）：生成物里的地址是**根相对路径**（`/api/v1/...`、`/img/...`），跟随实际访问源（workers.dev 或自定义域），换域名无需重建。
2. 设置 `SITE_BASE_URL=https://<worker>.<subdomain>.workers.dev`（或自定义域，构建环境变量）：输出该站点下的**绝对地址**（`https://…/api/v1/...`、`https://…/img/...`）。
   `index.json` 的 `cdn.api` / `cdn.images` 与所有 URL 字段同步切换；`*_local` 始终是相对 docs 根的 `img/xxx.jpg`。

第三方嵌入方在浏览器里请使用**当前站点源**拼基址（如 `new URL('/api/v1', location.origin).href`），或直接使用 `index.json` 的 `cdn` 字段。

## 2. 响应信封

除 `feed.json` 外，所有端点共用同一信封，字段顺序固定：

```json
{
  "api_version": "v1",
  "schema_version": 4,
  "generated_at": "2026-11-29T22:08:13+08:00",
  "generated_at_utc": "2026-11-29T14:08:13.000Z",
  "count": 50,
  "cdn": {
    "images": "/img",
    "api": "/api/v1"
  },
  "items": []
}
```

| 字段 | 类型 | 说明 |
|---|---|---|
| `api_version` | `"v1"` | API 大版本；破坏性改版才递增 |
| `schema_version` | number | 数据结构版本，当前 `4`；新增字段均为可选、向后兼容 |
| `generated_at` | string | 构建时刻，东八区 ISO（`+08:00`） |
| `generated_at_utc` | string | 同一时刻的 UTC（`Z`）表示，供只认 UTC 的消费方对齐 |
| `count` | number | `items` 条数；`index.json` 与 `feed.json` 为 `null` |
| `cdn` | object | 图片与本 API 的站点根：默认根相对 `/img`、`/api/v1`；配置 `SITE_BASE_URL` 后为站点绝对地址 |
| `items` | array | 数据数组 |

`games/<key>.json` 是唯一例外：用 `game` 单对象代替 `items`（`count: 1`），
避免调用方每次都写 `items[0]`。

## 3. 端点总览

| 路径 | 内容 | 何时用 |
|---|---|---|
| `index.json` | 端点自描述：地址、条数、更新时刻、计数 | 发现端点、判断数据新旧 |
| `news.json` | 全量资讯（默认 500 条，按发布时间倒序） | 站内搜索、归档 |
| `news/latest.json` | 最新 50 条资讯 | 嵌入方通常只读这个 |
| `games.json` | 全部游戏状态（`items[]`） | 一次拉全站 |
| `games/<key>.json` | 单款游戏状态（`game` 单对象） | 游戏详情、卡片 |
| `games/<key>/news.json` | 该游戏的全部资讯 | 卡片「最新动态」 |
| `games/<key>/media.json` | 该游戏的官方影像 | 卡片「官方影像」 |
| `media.json` | 全站官方影像（PV / 前瞻 / 短片） | 影像聚合页 |
| `images.json` | **静态图片索引**：每张图的用途、站点地址、兼容回退、本地路径、使用位置 | 预加载、图片代理、离线校验 |
| `birthdays.json` | 角色生日（按游戏聚合，只含有生日的游戏） | 生日日历 |
| `feed.json` | 全量 feed 镜像（与站点 `docs/feed.json` 同构，无信封） | 需要 `ui` / `publishers` 全量字段 |

`<key>` 取值见 `games.json` 的 `items[].key`，例如 `genshin` / `hsr` / `zzz` / `endfield` /
`arknights` / `wutheringwaves` / `bluearchive` / `azurpromilia` / `azurlane` / `yh` /
`nexusanima` / `silverpalace` / `petitplanet`。

`index.json` 的 `endpoints[]` 每项含 `path` / `url` / `raw_url` / `description` / `count` / `updated_at`：
`url` 是站点基址 + 路径；`raw_url` 仅为**向后兼容**保留，始终与 `url` 相同（不再指向任何 GitHub 原始地址）。

## 4. 时间与空值约定

- 所有对外时间都是**东八区 ISO 8601**（`2026-11-29T22:08:13+08:00`），不是 UTC；
  `generated_at_utc` 是唯一例外。
- 天数（`*_days` / `days_remaining` / `days_until`）按**东八区日历日差**计算，不是毫秒差四舍五入。
- 字段为空时**明确写 `null` 或 `[]`**，不省略键；调用方可以按结构写类型。
- 上游没查到数据时，字符串字段会出现这些**哨兵值**（不是英文 `null`）：
  `尚未上线` / `待定档` / `暂未公布` / `版本资讯更新中` / `时间待定`。
  需要「是否真的公布了」的判断请结合 `next_version_at`、`days_to_next_version` 等可空字段。

## 5. 游戏对象

`games.json` 的 `items[]` 与 `games/<key>.json` 的 `game` 是同一个结构。

### 5.1 标识、厂商与上线状态

| 字段 | 类型 | 说明 |
|---|---|---|
| `key` | string | 稳定 slug，用于所有子路径 |
| `game_name` | string | 中文名 |
| `icon_url` | string\|null | 游戏图标主地址（站点同源 `/img/...` 或 `SITE_BASE_URL` 绝对地址；未本地化时可能是原始外链） |
| `icon_url_fallback` | string\|null | 兼容保留的回退地址：与主地址相同（不再有第二个托管点） |
| `icon_url_local` | string\|null | 图标站内相对路径（`img/xxx.jpg`） |
| `publisher_key` | string | 厂商 key（与 `feed.publishers[]` 对应） |
| `publisher_name` | string | 厂商名 |
| `publisher_color` | string | 厂商强调色（UI 小圆点/下划线） |
| `stage` | `live`\|`prelaunch` | 已上线 / 预约中；预约游戏不输出正式卡池 |
| `official_account` | object\|null | `{ mid, name, url }`，B 站官方账号 |
| `download` | object | `{ available, label, url }`；`url` 可为 null |
| `release` | object | `{ label, date, days_until }`；预约游戏显示档期 |

### 5.2 版本与更新时间（重点）

| 字段 | 类型 | 说明 |
|---|---|---|
| `current_version` | string | 当前版本名，如 `7.2版本`、`「雪山降临1101」版本`；未识别时为 `版本资讯更新中` |
| `current_version_started_at` | string\|null | **当前版本的更新时间锚点**，东八区 ISO |
| `current_version_days` | number | 距该锚点已过去的天数（东八区日历日），0 = 今天 |
| `current_content` | string[] | 版本内容标题（最多 4 条，已清洗游戏名前缀） |
| `next_version` | string | 下个版本名；未公布时为 `暂未公布` / `待定档` |
| `next_version_at` | string\|null | 下个版本/期次的**预计时间**（官方公布或由卡池排期推导） |
| `next_version_kind` | `version`\|`phase`\|null | `version`=新版本；`phase`=同版本下一期 |
| `next_content` | string[] | 下版本已公布内容（最多 3 条） |
| `days_to_next_version` | number\|null | 距下个版本的天数；无时间依据时为 null |
| `next_node_at` | string\|null | 下个「节点」时间：版本号未公布时用卡池排期兜底 |
| `next_node_label` | string\|null | 节点文案，如 `本期卡池结束（锻砧、行囊与蜜糖）` |
| `next_node_kind` | `pool_start`\|`pool_end`\|null | 节点类型 |
| `next_node_source` | string\|null | 该节点来自哪个信源 id |

> **关于「版本更新时间」的精度**：`current_version_started_at` 是当前版本开始时刻的**最佳可得锚点**，
> 依次尝试 ① 官方「X 版本将于 … 上线」公告时刻 ② 同期卡池开池时间 ③ 版本话题首次出现时间。
> 它不是官方秒级开服时刻；需要「官方精确维护时间」请以 `up_banners[].sources[]` 里的官方公告为准。

### 5.3 前置前瞻

| 字段 | 类型 | 说明 |
|---|---|---|
| `preview_status` | string | `已发布` / `尚未发布` |
| `preview_title` | string\|null | 前瞻节目标题 |
| `preview_start_at` | string\|null | 前瞻首播/发布时间 |
| `preview_replay_url` | string\|null | 回放地址（B 站视频） |
| `preview_images` | string[] | 前瞻封面主地址（站点同源 `/img/...` 或站点绝对地址） |
| `preview_images_fallback` | string[] | 兼容保留的回退地址（与主地址相同），按下标对齐 |
| `preview_images_local` | string[] | 对应的站内相对路径，按下标对齐 |

### 5.4 卡池与 UP 角色

`up_banners[]`（角色/标准/限定/庆典等）与 `pact_banners[]`（异环「协定棋盘」）结构相同：

| 字段 | 类型 | 说明 |
|---|---|---|
| `label` | string | 期次 / 阶段标签，如 `7.2 活动祈愿`、`常驻标准寻访 198 期` |
| `phase` | string\|null | 上下半场等阶段标记 |
| `pool_name` | string\|null | 官方池名，如 `锻砧、行囊与蜜糖` |
| `pool_type` | string | `limited_character` / `rerun_character` / `standard_character` / `fes` / `pact` / `weapon` / `other` |
| `pool_type_label` | string\|null | 上述类型的中文标签 |
| `characters` | string[] | **UP 角色**（已过角色名单校验与去重；武器池不计入） |
| `start_at` | string\|null | 开池时间，东八区 ISO；官方未公布时为 null |
| `end_at` | string\|null | 结束时间；官方未公布时为 null |
| `status` | string | `进行中` / `未开始` / `已结束` / `时间待定` |
| `days_remaining` | number\|null | 仅 `进行中` 有意义；无结束时间时为 null |
| `confidence` | `high`\|`low` | `low` = 仅单一非官方信源，UI 标「待核实」，建议自行复核 |
| `sources` | array | 该卡池采用的信源：`{ id, tier, url, fetched_at }` |
| `version` | string\|null | 归属版本号（若能判定） |
| `note` | string\|null | 解析备注（时间如何锚定等） |
| `source` | string\|null | 主信源 id |

另有：

| 字段 | 类型 | 说明 |
|---|---|---|
| `current_up_characters` | string[] | 当期 UP 角色汇总（进行中的卡池优先） |

> UI 会过滤 `pool_type === 'weapon'`，武器池不展示；API 仍原样保留，调用方可自行决定。

### 5.4.1 外观奖池（`seasonal_curios`）

有些游戏抽/兑的不是角色，而是外观——《星布谷地》的「星海唤舟」抽服饰套装与主题家具、用「小星线 / 小积木」在「奇兑」里换外观。
这类内容走独立字段 `seasonal_curios[]`（结构与 `up_banners[]` 同构，便于前端复用同一套渲染），**不进 `current_up_characters`**：

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | string | `<source_id>:<奇物名>`，稳定去重键 |
| `pool_name` | string | 官方池名 = 当季奇物名，如 `寻梦星河` |
| `kind` | string | `outfit` / `furniture` / `exchange_outfit` / `exchange_furniture` / `other` |
| `kind_label` | string | 中文标签：服饰套装 / 主题家具 / 服饰奇兑 / 家具奇兑 |
| `channel` | string | `draw`（星海唤舟）/ `exchange`（奇兑） |
| `channel_label` | string | 星海唤舟 / 奇兑 |
| `items` | string[] | 该期可获得的外观物件名（官方公示里与池名同名） |
| `version` | string\|null | 归属版本，如 `0.95` / `1.0` |
| `start_at` / `end_at` | string\|null | 期间，东八区 ISO；官方公示解析不到时为 null |
| `status` / `days_remaining` | string / number\|null | 与 `up_banners[]` 完全同口径 |
| `confidence` / `sources` / `evidence` | — | 同 `up_banners[]`；`evidence` 是概率公示原文摘要 |

> 该字段同时承载「非角色有限外观奖池」：《白银之城》的「拾星入夜」（10 枚珍宝彩蛋，抽满 10 次获得全部奖品）由 B 站官号正文解析（`bili-dynamics-curios`，L0，读本地库存、离线可重建）；`kind` 仍为 `other`，中文标签由 `kind_label`（如「限时外观奖池」）与 `channel_label`（官方入口名，如「拾星入夜」）覆盖，因此前端板块标题保持中性「外观奖池」。
>
> 数据源：星布谷地是官方概率公示 JSON（`prod-gacha-public-cn-outer.hygxbgd.com/api/v1/gacha/public/activities`，L0，无签名无登录）。
> 没有登记奇物信源的游戏该字段恒为 `[]`，前端整块隐藏；信源全挂时保留上一版数据并写 `data/health.json` 的 `curio_warnings`。

### 5.5 当前活动 / 预约里程碑

`events[]`：

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | string | 稳定 id（`curated:` / `official:` 前缀） |
| `title` | string | 活动名 |
| `category` | `event`\|`prelaunch` | 正式活动 / 预约预热 |
| `status` | string | `进行中` / `即将开始` / `已结束` / `时间待定` |
| `start_at` / `end_at` | string\|null | 东八区 ISO |
| `days_remaining` | number\|null | 剩余天数（仅进行中） |
| `note` | string\|null | 补充说明 |
| `url` | string\|null | 官方公告 / 动态 |
| `source` | `curated`\|`official` | 人工整理 / 官方 |

### 5.6 角色生日

`birthdays[]`（没有数据时是 `[]`，UI 整块隐藏）：

| 字段 | 类型 | 说明 |
|---|---|---|
| `character` | string | 角色名 |
| `month_day` | string | `MM-DD` |
| `next_at` | string | 下一次生日 00:00（东八区） |
| `days_until` | number | 距下次生日天数 |
| `days_since` | number\|null | 距刚过去的生日天数；未来生日为 null |
| `state` | string | `today` / `upcoming` / `recent` / `far` |
| `url` | string\|null | 官方生日贺图动态 |
| `source` | `curated`\|`official` | 数据来源 |

### 5.7 信源

| 字段 | 类型 | 说明 |
|---|---|---|
| `sources` | array | 该游戏最近采用的资讯信源：`{ title, url, type, claims, checked_at }` |
| `facts_checked_at` | string | 本款游戏事实字段最后核验时刻 |

## 6. 资讯对象（news）

`news.json` / `news/latest.json` / `games/<key>/news.json` 的 `items[]`：

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | string | 动态 / 视频 id |
| `game_key` / `game_name` | string | 归属游戏 |
| `title` | string | 标题（可能含 `#话题#`） |
| `summary` | string | 正文摘要 |
| `url` | string | B 站原帖 / 视频 |
| `published_at` | string | 发布时间（东八区 ISO） |
| `type` | string | `video` / `forward` / `dynamic` |
| `images` | `ApiImageRef[]` | 资讯图，`{ url, fallback, local }` 对象（见 §8） |
| `cover` | `ApiImageRef`\|null | 封面，无封面为 null |

## 7. 影像对象（media）

`media.json` / `games/<key>/media.json` 的 `items[]`：

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | string | `<game_key>:<bvid\|id>` |
| `game_key` / `game_name` | string | 归属游戏 |
| `category` / `category_label` | string | `version_pv`（版本 PV）/ `character_pv`（角色 PV）/ `preview_program`（版本前瞻）/ `short_film`（动画短片）/ `promotional_pv`（宣传影像）/ `other`（其他官方视频：EP、Vlog、高光、幕后等）；`category_label` 为对应中文名。**所有官方视频都会收录**（按 `published_at` 倒序；旧版只收前 5 类会丢掉最新视频），前端每款取最新 10 条 |
| `title` | string | 视频标题 |
| `description` | string\|null | 简介 |
| `version` | string\|null | 归属版本（可空） |
| `bvid` | string\|null | B 站 BV 号 |
| `published_at` | string | 发布时间（东八区 ISO） |
| `duration` | string\|null | `mm:ss` |
| `url` | string | 视频页地址 |
| `player_url` | string | 可直接 iframe 的播放器地址 |
| `poster_url` | string\|null | 封面主地址（站点同源 `/img/...` 或站点绝对地址） |
| `poster_url_fallback` | string\|null | 兼容保留的回退地址（与主地址相同） |
| `poster_url_local` | string\|null | 封面站内相对路径 |
| `source` | object\|null | `{ platform, official_mid, dynamic_url }` |

## 8. 图片资源（静态图片怎么取）

图片与站点同源。每条图片引用是「站点主地址 → 兼容 fallback → local」三件套：

```json
{
  "url": "/img/ab12.jpg",
  "fallback": "/img/ab12.jpg",
  "local": "img/ab12.jpg"
}
```

| 字段 | 说明 |
|---|---|
| `url` | 主地址。已本地化的图是站点地址（默认 `/img/xxx.jpg`，设置 `SITE_BASE_URL` 后为 `https://<站点>/img/xxx.jpg`）；未本地化的长尾图是**原始外链**（如 B 站） |
| `fallback` | 兼容保留字段：与 `url` 相同。同源部署只有一个托管点，不再回退到 GitHub 或第三方 CDN |
| `local` | 相对 docs 根的站内路径（`img/xxx.jpg`），与站点同源拼接即可；未本地化为 null |

### 8.1 各实体的图片字段

| 实体 | 字段 | 形式 |
|---|---|---|
| 游戏图标 | `icon_url` + `icon_url_fallback` + `icon_url_local` | 三个并列字符串 |
| 前瞻封面 | `preview_images` + `preview_images_fallback` + `preview_images_local` | 三个按下标对齐的数组 |
| 影像封面 | `poster_url` + `poster_url_fallback` + `poster_url_local` | 三个并列字符串 |
| 资讯图 | `images[]` | `{ url, fallback, local }` 对象数组 |
| 资讯封面 | `cover` | `{ url, fallback, local }` 或 null |

### 8.2 图片总索引 `images.json`

```json
{
  "url": "/img/7b9eaa62e6d43d44.jpg",
  "fallback": "/img/7b9eaa62e6d43d44.jpg",
  "local": "img/7b9eaa62e6d43d44.jpg",
  "kind": "game_icon",
  "game_key": "arknights",
  "game_name": "明日方舟",
  "usages": [{ "type": "game", "id": "arknights", "title": "明日方舟" }]
}
```

- `kind`：`game_icon` / `game_preview` / `media_poster` / `news_image` / `news_cover`。
- `usages[]`：这张图在站点中出现的位置；`type` 为 `game` / `media` / `news`，`id` 对应游戏 key、影像 id、资讯 id。
- 按 `url` 去重；同一张图被多处引用时合并 `usages`。
- 想「预下载所有静态图」：取 `images.json`，筛 `local !== null`，直接用 `url`；或按 `cdn.images + '/' + local.replace(/^img\//, '')` 拼地址（`cdn.images` 为 `/img` 或站点绝对地址）。

### 8.3 直接按路径取图

图片文件本身也是同源公开静态资源，不经过 API：

```
/img/<sha1>.<ext>                                  （相对当前站点源）
https://<your-site>/img/<sha1>.<ext>               （站点绝对地址）
```

`local` 字段就是 `img/<sha1>.<ext>` 这一相对 docs 根的路径；`url` 字段是可直接引用的站点地址。

## 9. WebUI 区块 ↔ API 对照

| 页面区块 | 端点 | 字段 |
|---|---|---|
| 顶部「N 款游戏 / 更新时间」 | `index.json` 或 `feed.json` | `counts` / `generated_at` |
| 厂商标签页 | `feed.json` | `publishers[]` + 各游戏 `publisher_key` |
| 游戏名 / 图标 / 厂商 / 上线徽标 | `games/<key>.json` | `game_name` / `icon_*` / `publisher_*` / `stage` |
| 「当前版本」 | `games/<key>.json` | `current_version` |
| 版本更新于（提示） | `games/<key>.json` | `current_version_started_at` / `current_version_days` |
| 「下个节点 / 距离更新」 | `games/<key>.json` | `next_version` / `next_node_*` / `days_to_next_version` |
| 「版本内容」标签 | `games/<key>.json` | `current_content[]` |
| 「前瞻」 | `games/<key>.json` | `preview_*` |
| 「官方影像」 | `games/<key>/media.json` | `items[]` |
| 「限定卡池」（池名 / 类型 / 角色 / 剩余） | `games/<key>.json` | `up_banners[]` |
| 「协定卡池」 | `games/<key>.json` | `pact_banners[]` |
| 「外观奖池」（非角色） | `games/<key>.json` | `seasonal_curios[]` |
| 「当期推荐」 | `games/<key>.json` | `current_up_characters[]` |
| 「当前活动 / 预约进度」 | `games/<key>.json` | `events[]` |
| 「角色生日」 | `games/<key>.json` 或 `birthdays.json` | `birthdays[]` |
| 「最新动态」 | `games/<key>/news.json` | `items[]` |
| 「信源 N 条」弹窗 | `games/<key>.json` | `official_account` / `sources[]` |
| 预约条（未开放下载 / 档期） | `games/<key>.json` | `stage` / `download` / `release` |
| 所有图片 | `images.json` + 各实体图片字段 | 见 §8 |

## 10. 示例

### 10.1 渲染一张游戏卡片

```js
const BASE = new URL('/api/v1', location.origin).href; // 或 index.json 的 cdn.api（绝对地址）
const key = 'endfield';

const [{ game }, news, media] = await Promise.all([
  fetch(`${BASE}/games/${key}.json`).then(r => r.json()),
  fetch(`${BASE}/games/${key}/news.json`).then(r => r.json()),
  fetch(`${BASE}/games/${key}/media.json`).then(r => r.json()),
]);

console.log(game.current_version, game.current_version_started_at);
console.log(game.up_banners.map(b => `${b.pool_name}: ${b.characters.join('/')}`));
console.log(news.items.slice(0, 6), media.items.slice(0, 10));
```

### 10.2 只要「进行中的卡池 + 角色 + 结束时间」

```js
const { items } = await fetch(BASE + '/games.json').then(r => r.json());
const live = items.flatMap(g =>
  (g.up_banners || [])
    .filter(b => b.status === '进行中' && b.pool_type !== 'weapon')
    .map(b => ({
      game: g.game_name,
      pool: b.pool_name || b.label,
      characters: b.characters,
      until: b.end_at,
      days_left: b.days_remaining,
      verified: b.confidence === 'high',
    })),
);
```

### 10.3 只要图片地址（含降级）

```js
const { items } = await fetch(BASE + '/images.json').then(r => r.json());
const locals = items.filter(i => i.local);
const src = img => img.url || img.fallback || img.local;
```

> 浏览器里 `BASE` 用 `new URL('/api/v1', location.origin).href`；服务端脚本请把站点源换成你的实际域名
> （如 `https://<worker>.<subdomain>.workers.dev`），或先读 `index.json` 的 `cdn.api`。

### 10.4 全站最新资讯

```js
const { items } = await fetch(BASE + '/news/latest.json').then(r => r.json());
for (const n of items) {
  console.log(n.published_at, n.game_name, n.title);
}
```

## 11. 缓存、体积与限制

- **刷新频率**：GitHub Actions 每天北京时间 09:30 抓取并生成数据，Cloudflare Workers Builds 构建部署；静态文件本身没有服务端逻辑。
- **边缘缓存**：`apps/web/public/_headers` 随构建复制到 `docs/_headers`，Cloudflare Workers 静态资源据此给
  `/api/v1/*` 与 `/feed.json` 设 `Cache-Control: public, max-age=300`（5 分钟）与 `Access-Control-Allow-Origin: *`，
  `/assets/*` 一年 `immutable`；并附带 `X-Content-Type-Options: nosniff` 等安全头。
- **建议缓存**：客户端本地缓存 30 分钟以上；先读 `index.json` 的 `generated_at` 判断是否需要更新。
- **体积参考**：`news.json` ≈ 0.8 MB，`images.json` ≈ 0.6 MB，`games.json` ≈ 0.1 MB，
  `media.json` ≈ 0.1 MB，单款游戏 `games/<key>.json` ≈ 10 KB，`games/<key>/news.json` ≈ 30–120 KB。
  嵌入只读最新资讯时用 `news/latest.json`；只读一款游戏时不要拉 `games.json` 或 `feed.json`。
- **数据完整性**：卡池角色只取**官方公告**；没有官方依据时 `up_banners` 为 `[]`，不猜角色。
  版本号 / 更新时间也可能缺失，此时用哨兵值 + 可空字段表达（见 §4）。
- **图片长尾**：超出本地化配额的图仍是原始外链，`local` 为 null；不要假设所有图都能本地托管。

## 12. 变更记录

| 日期 | 变更 |
|---|---|
| 2026-11-26 | API v1 上线：`index` / `news` / `news/latest` / `games` / `games/<key>` / `media` / `birthdays` / `feed`，schema 4 |
| 2026-11-29 | 新增 `current_version_started_at` / `next_version_at`（版本更新时间可直接取用）；新增 `games/<key>/news.json` / `games/<key>/media.json`（按游戏切片）；新增 `images.json`（全站静态图片三地址索引）；`index.counts` 增加 `images` |
| 2026-12-27 | 资源地址迁到站点同源（Cloudflare Workers）：`cdn` 改为站点基址 `/api/v1`、`/img`（或 `SITE_BASE_URL` 绝对地址）；所有图片 URL 字段改为站点地址，`*_fallback` 与主地址相同；`endpoints[].raw_url` 仅作兼容保留；不再使用第三方 CDN 或 GitHub 直链 |
| 2026-12-27 | 版本行纠错：新增 `days_to_next_node`（与 `next_node_at` 同源）；`days_to_next_version` 仅与 `next_version_at` 同源时输出、不再用卡池天数回填；活动/演出/装扮不再被当成版本；`current_version_started_at` 不再取前瞻/PV/话题日期 |
| 2026-12-27 | 新增视频播放 Worker 接口 `/api/bili/play`、`/api/bili/stream`（非静态 API，见 §13） |

## 13. 视频播放（Worker 动态接口，不是静态 JSON）

静态 API（`/api/v1/*`）之外，站点还有一个 Cloudflare Worker 入口（`apps/worker/src/index.ts`，详见 `apps/worker/README.md`），用于「官方影像」在站内播放：

- `GET /api/bili/play?bvid=BV...`：Worker 用环境变量 Secret **`BILIBILI_COOKIE`**（站点所有者的 B 站账号 Cookie，仅存在 Worker 端、不会下发给浏览器）调用 B 站 `view` + `playurl` 解析视频（MP4 720p），返回 `{ ok:true, bvid, cid, aid, title, duration, quality, format, stream, expires_at }`；`stream` 是本站同源 `/api/bili/stream?...` 短时签名链接（HMAC，2 小时有效）。错误统一 `{ ok:false, error:{ code, message } }`。
- `GET / HEAD /api/bili/stream?...`：校验签名与过期时间后，带 `Referer: https://www.bilibili.com/` 与浏览器 UA 代理转发 B 站视频流（支持 Range / 206），不携带 Cookie 访问 CDN；上游主地址失败时依次尝试备用地址；响应带 `Cache-Control: public, max-age=3600` 与 `Access-Control-Allow-Origin: *`。
- 路由：`wrangler.jsonc` 的 `assets.run_worker_first: ["/api/bili/*"]` 只把这两个端点交给 Worker；`/api/v1/*`、`/feed.json`、`/img/*` 仍由静态资源直接服务（行为与缓存规则不变）。
- 前端「官方影像」优先调用 `/api/bili/play` 用 `<video>` 内嵌播放；Worker 不可用（本地静态预览 / 接口失败）时自动回退到 B 站官方 iframe 播放器；`/api/v1` 的静态数据与字段不受影响。
- 出口风控：Worker / 中转出口直连 B 站 API 可能返回 412；此时可配置 `BILI_RELAY_URL` + `BILI_RELAY_SECRET`（B 站 API 中转，HMAC 签名协议，见 `apps/worker/README.md`），`view`/`playurl` 优先经中转、失败回退直连；两项都不写进仓库。
- Cookie 配置：Cloudflare Dashboard → Workers & Pages → `gamenewspull` → Settings → Variables and Secrets → Secret `BILIBILI_COOKIE`；或 `node scripts/set-cf-secret.mjs` / `npx wrangler secret put`。没有 Cookie 时 Worker 会尝试匿名解析（公开视频可用；需要登录/会员/充电的视频可能失败）。
