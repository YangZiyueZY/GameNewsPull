<script setup lang="ts">
// 本项目「游戏资讯 / 图片 API」完整文档页。
// 数据优先读线上自描述的 index.json + games.json；取不到就退回内置清单并明确提示，
// 保证离线也能查字段。文档覆盖 WebUI 上出现的全部游戏信息与静态图片。
// 站点托管于 Cloudflare Workers，API 与图片跟站点同源：基址与示例地址在浏览器内用
// location.origin 动态拼出，不写死任何 GitHub / workers 子域。
import { computed, onMounted, ref } from 'vue';
import { fmtDate } from './lib/format';

interface Endpoint {
  path: string;
  description?: string | null;
  count?: number | null;
  url?: string;
  raw_url?: string;
}

interface ApiIndex {
  api_version?: string;
  schema_version?: number;
  generated_at?: string;
  generated_at_utc?: string;
  counts?: { games?: number; news?: number; media?: number; images?: number };
  endpoints?: Endpoint[];
  cdn?: { images?: string; api?: string };
}

interface BannerLite {
  label?: string;
  pool_name?: string | null;
  pool_type?: string | null;
  status?: string;
  characters?: string[];
  end_at?: string | null;
  days_remaining?: number | null;
}

interface GameLite {
  key: string;
  game_name: string;
  stage?: string;
  current_version?: string | null;
  current_version_started_at?: string | null;
  current_version_days?: number | null;
  next_version?: string | null;
  next_version_at?: string | null;
  next_node_label?: string | null;
  next_node_at?: string | null;
  days_to_next_version?: number | null;
  days_to_next_node?: number | null;
  up_banners?: BannerLite[];
  pact_banners?: BannerLite[];
}

const emit = defineEmits<{ (e: 'close'): void }>();

const loading = ref(true);
const error = ref('');
const index = ref<ApiIndex | null>(null);
const games = ref<GameLite[]>([]);
const copied = ref('');
// 深链：#api-coverage / #api-version 等，打开后定位到对应小节
const initialHash = typeof location !== 'undefined' ? location.hash : '';

const FALLBACK_ENDPOINTS: Endpoint[] = [
  { path: 'index.json', description: '端点自描述 + 计数 + 生成时间' },
  { path: 'news.json', description: '全量资讯（含图片对象）' },
  { path: 'news/latest.json', description: '最新 50 条（嵌入首选）' },
  { path: 'games.json', description: '全部游戏状态 + 当期卡池' },
  { path: 'games/<key>.json', description: '单款游戏（如 games/endfield.json）' },
  { path: 'games/<key>/news.json', description: '该游戏的全部资讯' },
  { path: 'games/<key>/media.json', description: '该游戏的官方影像' },
  { path: 'media.json', description: '官方影像（该官号全部视频：PV / 前瞻 / 短片 / EP / 高光 / 其他，按发布时间倒序，前端每款取最新 10 条）' },
  { path: 'images.json', description: '静态图片索引（站点地址 + 兼容回退 + 本地路径 + 使用位置）' },
  { path: 'birthdays.json', description: '角色生日（按游戏聚合）' },
  { path: 'feed.json', description: '全量 feed 镜像（与站点同构）' },
];

const endpoints = computed<Endpoint[]>(() => {
  const list = index.value?.endpoints ?? [];
  return list.length ? list : FALLBACK_ENDPOINTS;
});

// 站点 API 基址 = 当前访问源（Cloudflare Workers 的 workers.dev 或自定义域）。
// index.json 的 cdn 可能是根相对 /api/v1 或构建时 SITE_BASE_URL 拼出的绝对地址；
// 展示统一按当前 location.origin 重拼，保证换域名后文档里的地址仍然指向访客正在访问的站点。
const siteOrigin = typeof location !== 'undefined' ? location.origin : '';
function sameOriginPath(value: string | undefined, fallbackPath: string): string {
  let path = fallbackPath;
  if (value) {
    if (/^https?:\/\//i.test(value)) {
      try { path = new URL(value).pathname; } catch { path = fallbackPath; }
    } else {
      path = value;
    }
  }
  if (!path.startsWith('/')) path = '/' + path;
  return siteOrigin + path.replace(/\/+$/, '');
}
// 兼容过渡期：index.json 若仍是旧版地址（路径里不含 /api/v1、/img），一律回退到当前站点源的同源路径
const cdnBase = computed(() => {
  const base = sameOriginPath(index.value?.cdn?.api, '/api/v1');
  return /\/api\/v1$/.test(base) ? base : sameOriginPath(undefined, '/api/v1');
});
const imageBase = computed(() => {
  const base = sameOriginPath(index.value?.cdn?.images, '/img');
  return /\/img$/.test(base) ? base : sameOriginPath(undefined, '/img');
});
const siteBase = siteOrigin + '/';
const generated = computed(() => index.value?.generated_at || '（读取中）');

const counts = computed(() => index.value?.counts || {});

function countOf(path: string): number | null {
  const ep = endpoints.value.find((e) => e.path === path);
  return typeof ep?.count === 'number' ? ep.count : null;
}

function endpointUrl(path: string): string {
  const ep = endpoints.value.find((e) => e.path === path);
  if (ep?.url) {
    const url = sameOriginPath(ep.url, '/api/v1/' + path);
    if (url.includes('/api/v1/')) return url;
  }
  return cdnBase.value + '/' + path;
}

const coverage = computed(() => games.value.map((g) => {
  const banners = (g.up_banners || []).filter((b) => b.pool_type !== 'weapon');
  const live = (g.up_banners || []).filter((b) => b.status === '进行中');
  const chars = [...new Set(live.flatMap((b) => b.characters || []))];
  const versionUsable = !!g.next_version && !['暂未公布', '待定档', '—', ''].includes(g.next_version);
  return {
    key: g.key,
    name: g.game_name,
    stage: g.stage || 'live',
    version: g.current_version || '—',
    startedAt: g.current_version_started_at || null,
    versionDays: g.current_version_days,
    next: versionUsable ? g.next_version : (g.next_node_label || g.next_version || '—'),
    nextAt: versionUsable ? g.next_version_at : (g.next_node_at || g.next_version_at),
    daysToNext: g.days_to_next_version ?? g.days_to_next_node ?? null,
    bannerCount: banners.length,
    liveChars: chars,
    newsCount: countOf('games/' + g.key + '/news.json'),
    mediaCount: countOf('games/' + g.key + '/media.json'),
  };
}));

const versionExample = computed(() => {
  const hit = games.value.find((g) => !!g.current_version_started_at);
  if (!hit) return null;
  return {
    key: hit.key,
    name: hit.game_name,
    version: hit.current_version || '—',
    startedAt: hit.current_version_started_at!,
    days: hit.current_version_days ?? 0,
  };
});

async function load() {
  loading.value = true;
  error.value = '';
  try {
    const [idx, gs] = await Promise.all([
      fetch(new URL('api/v1/index.json', document.baseURI).href + '?t=' + Date.now()).then((r) => {
        if (!r.ok) throw new Error('index.json HTTP ' + r.status);
        return r.json();
      }),
      fetch(new URL('api/v1/games.json', document.baseURI).href + '?t=' + Date.now()).then((r) => {
        if (!r.ok) throw new Error('games.json HTTP ' + r.status);
        return r.json();
      }),
    ]);
    index.value = idx as ApiIndex;
    games.value = (gs?.items || []) as GameLite[];
  } catch (e: any) {
    error.value = e?.message || String(e);
  } finally {
    loading.value = false;
  }
}

async function copy(text: string, tag: string) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const el = document.createElement('textarea');
    el.value = text;
    document.body.appendChild(el);
    el.select();
    document.execCommand('copy');
    el.remove();
  }
  copied.value = tag;
  window.setTimeout(() => { if (copied.value === tag) copied.value = ''; }, 1600);
}

function go(id: string) {
  document.getElementById('api-' + id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

const nav = [
  { id: 'overview', label: '概览与基址' },
  { id: 'endpoints', label: '端点总览' },
  { id: 'coverage', label: '数据覆盖' },
  { id: 'game', label: '游戏字段' },
  { id: 'version', label: '版本更新时间' },
  { id: 'banners', label: '卡池与角色' },
  { id: 'images', label: '静态图片' },
  { id: 'mapping', label: '界面区块对照' },
  { id: 'examples', label: '调用示例' },
  { id: 'cache', label: '缓存与限制' },
];

const identityFields: Array<[string, string, string]> = [
  ['key', 'string', '稳定 slug，所有子路径都用它'],
  ['game_name', 'string', '中文名'],
  ['icon_url / icon_url_fallback / icon_url_local', 'string|null', '图标主地址（站点同源）/ 兼容回退（同主地址）/ 站内相对路径'],
  ['publisher_key / publisher_name / publisher_color', 'string', '厂商 key、名称、强调色'],
  ['stage', 'live|prelaunch', '已上线 / 预约中；预约游戏不输出正式卡池'],
  ['official_account', 'object|null', '{ mid, name, url } B 站官方账号'],
  ['download', 'object', '{ available, label, url }'],
  ['release', 'object', '{ label, date, days_until }'],
];

const versionFields: Array<[string, string, string]> = [
  ['current_version', 'string', '当前版本名；未识别时为「版本资讯更新中」'],
  ['current_version_started_at', 'string|null', '当前版本的更新时间锚点（东八区 ISO）'],
  ['current_version_days', 'number', '距更新锚点已过天数（0 = 今天）'],
  ['current_content', 'string[]', '版本内容标题（最多 4 条）'],
  ['next_version', 'string', '下个版本名；未公布时为「暂未公布 / 待定档」'],
  ['next_version_at', 'string|null', '下个版本/期次的预计时间'],
  ['next_version_kind', 'version|phase|null', '新版本 / 同版本下一期'],
  ['next_content', 'string[]', '下版本已公布内容（最多 3 条）'],
  ['days_to_next_version', 'number|null', '距下个版本的天数（仅与 next_version_at 同源时输出，不再用卡池天数回填）'],
  ['days_to_next_node', 'number|null', '距下个卡池排期节点的天数（与 next_node_at 同源）'],
  ['next_node_at / next_node_label / next_node_kind / next_node_source', 'mixed', '版本号未公布时的真实下个节点（卡池开始 / 结束）；next_node_kind 为 pool_start | pool_end'],
  ['preview_status / preview_title / preview_start_at / preview_replay_url', 'mixed', '前瞻状态、标题、时间、回放'],
  ['preview_images（+ _fallback / _local）', 'string[]', '前瞻封面地址：站点主地址 / 兼容回退 / 本地相对路径，按下标对齐'],
];

const bannerFields: Array<[string, string, string]> = [
  ['label', 'string', '期次 / 阶段标签，如「7.2 活动祈愿」'],
  ['pool_name', 'string|null', '官方池名，如「锻砧、行囊与蜜糖」'],
  ['pool_type / pool_type_label', 'string', 'limited_character / rerun_character / standard_character / fes / pact / weapon / other'],
  ['characters', 'string[]', 'UP 角色（已校验去重；武器池不计入）'],
  ['start_at / end_at', 'string|null', '开池 / 结束时间；官方未公布为 null'],
  ['status', 'string', '进行中 / 未开始 / 已结束 / 时间待定'],
  ['days_remaining', 'number|null', '仅进行中有意义'],
  ['confidence', 'high|low', 'low = 单一非官方信源，UI 标「待核实」'],
  ['sources', 'array', '{ id, tier, url, fetched_at }，可回溯'],
];

const eventFields: Array<[string, string, string]> = [
  ['id', 'string', '稳定 id（curated: / official:）'],
  ['title', 'string', '活动名'],
  ['category', 'event|prelaunch', '正式活动 / 预约预热'],
  ['status', 'string', '进行中 / 即将开始 / 已结束 / 时间待定'],
  ['start_at / end_at', 'string|null', '东八区 ISO'],
  ['days_remaining', 'number|null', '剩余天数'],
  ['note / url / source', 'mixed', '说明 / 公告链接 / curated|official'],
];

const birthdayFields: Array<[string, string, string]> = [
  ['character', 'string', '角色名'],
  ['month_day', 'string', 'MM-DD'],
  ['next_at', 'string', '下一次生日 00:00（东八区）'],
  ['days_until / days_since', 'number|null', '距下次 / 距刚过去的天数'],
  ['state', 'string', 'today / upcoming / recent / far'],
  ['url / source', 'mixed', '官方贺图动态 / curated|official'],
];

const imageFields: Array<[string, string, string]> = [
  ['游戏图标', 'icon_url + icon_url_fallback + icon_url_local', '三个并列字符串'],
  ['前瞻封面', 'preview_images + _fallback + _local', '三个按下标对齐的数组'],
  ['影像封面', 'poster_url + poster_url_fallback + poster_url_local', '三个并列字符串'],
  ['资讯图', 'images[]', '{ url, fallback, local } 对象数组'],
  ['资讯封面', 'cover', '{ url, fallback, local } 或 null'],
];

const mappingRows: Array<[string, string, string]> = [
  ['顶部游戏数 / 更新时间', 'index.json 或 feed.json', 'counts / generated_at'],
  ['厂商标签页', 'feed.json', 'publishers[] + publisher_key'],
  ['游戏名 / 图标 / 厂商 / 上线徽标', 'games/<key>.json', 'game_name / icon_* / publisher_* / stage'],
  ['「当前版本」', 'games/<key>.json', 'current_version'],
  ['「版本更新于」', 'games/<key>.json', 'current_version_started_at / current_version_days'],
  ['「下个节点 / 距离更新」', 'games/<key>.json', '已公布日期：next_version / next_version_at / days_to_next_version；版本未公布：next_node_* / days_to_next_node'],
  ['「版本内容」标签', 'games/<key>.json', 'current_content[]'],
  ['「前瞻」', 'games/<key>.json', 'preview_*'],
  ['「官方影像」', 'games/<key>/media.json', 'items[]'],
  ['「限定卡池」', 'games/<key>.json', 'up_banners[]'],
  ['「协定卡池」', 'games/<key>.json', 'pact_banners[]'],
  ['「当期推荐」', 'games/<key>.json', 'current_up_characters[]'],
  ['「当前活动 / 预约进度」', 'games/<key>.json', 'events[]'],
  ['「角色生日」', 'games/<key>.json 或 birthdays.json', 'birthdays[]'],
  ['「最新动态」', 'games/<key>/news.json', 'items[]'],
  ['信源弹窗', 'games/<key>.json', 'official_account / sources[]'],
  ['预约条（未开放下载 / 档期）', 'games/<key>.json', 'stage / download / release'],
  ['所有图片', 'images.json + 各实体图片字段', '见「静态图片」'],
];

const envelopeSample = computed(() => JSON.stringify({
  api_version: 'v1',
  schema_version: index.value?.schema_version ?? 4,
  generated_at: index.value?.generated_at ?? '2026-11-29T22:08:13+08:00',
  generated_at_utc: index.value?.generated_at_utc ?? '2026-11-29T14:08:13.000Z',
  count: 50,
  cdn: { images: imageBase.value, api: cdnBase.value },
  items: [],
}, null, 2));

const imageSample = computed(() => {
  const url = imageBase.value + '/7b9eaa62e6d43d44.jpg';
  return JSON.stringify({
    url,
    fallback: url,
    local: 'img/7b9eaa62e6d43d44.jpg',
    kind: 'game_icon',
    game_key: 'arknights',
    game_name: '明日方舟',
    usages: [{ type: 'game', id: 'arknights', title: '明日方舟' }],
  }, null, 2);
});

const quickStart = computed(() => [
  "const BASE = '" + cdnBase.value + "';",
  '// ① 端点总览（条数 / 生成时间 / 各端点地址）',
  "const index = await fetch(BASE + '/index.json').then(r => r.json());",
  '// ② 一款游戏的全部状态：版本、更新时间、卡池角色、活动、生日',
  "const { game } = await fetch(BASE + '/games/endfield.json').then(r => r.json());",
  '// ③ 这款游戏的资讯与影像（卡片上的「最新动态 / 官方影像」）',
  "const news  = await fetch(BASE + '/games/endfield/news.json').then(r => r.json());",
  "const media = await fetch(BASE + '/games/endfield/media.json').then(r => r.json());",
  '// ④ 页面用到的全部图片（站点地址 / 兼容回退 / 本地相对路径）',
  "const images = await fetch(BASE + '/images.json').then(r => r.json());",
].join('\n'));

const versionSample = computed(() => {
  const ex = versionExample.value;
  return [
    '{',
    '  "key": "' + (ex?.key ?? 'endfield') + '",',
    '  "game_name": "' + (ex?.name ?? '明日方舟：终末地') + '",',
    '  "current_version": "' + (ex?.version ?? '「穿越甚大蘑境与你相逢」版本') + '",',
    '  "current_version_started_at": "' + (ex?.startedAt ?? '2026-11-25T12:00:00+08:00') + '",',
    '  "current_version_days": ' + (ex?.days ?? 0) + ',',
    '  "next_version": "2.0版本",',
    '  "next_version_at": null,',
    '  "days_to_next_version": null,',
    '  "next_node_at": null,',
    '  "next_node_label": null,',
    '  "days_to_next_node": null',
    '}',
  ].join('\n');
});

const cardSample = computed(() => [
  "const BASE = '" + cdnBase.value + "';",
  "const key = 'endfield';",
  '',
  'const [{ game }, news, media] = await Promise.all([',
  "  fetch(BASE + '/games/' + key + '.json').then(r => r.json()),",
  "  fetch(BASE + '/games/' + key + '/news.json').then(r => r.json()),",
  "  fetch(BASE + '/games/' + key + '/media.json').then(r => r.json()),",
  ']);',
  '',
  'console.log(game.current_version, game.current_version_started_at);',
  "console.log(game.up_banners.map(b => (b.pool_name || b.label) + ': ' + b.characters.join('/')));",
  'console.log(news.items.slice(0, 6), media.items.slice(0, 10));',
].join('\n'));

const bannerSample = computed(() => [
  "const BASE = '" + cdnBase.value + "';",
  "const { items } = await fetch(BASE + '/games.json').then(r => r.json());",
  '',
  'const live = items.flatMap(g =>',
  '  (g.up_banners || [])',
  "    .filter(b => b.status === '进行中' && b.pool_type !== 'weapon')",
  '    .map(b => ({',
  '      game: g.game_name,',
  '      pool: b.pool_name || b.label,',
  '      characters: b.characters,',
  '      until: b.end_at,',
  '      days_left: b.days_remaining,',
  "      verified: b.confidence === 'high',",
  '    })),',
  ');',
].join('\n'));

onMounted(async () => {
  await load();
  const id = initialHash.replace(/^#/, '');
  if (id.startsWith('api-')) {
    window.setTimeout(() => document.getElementById(id)?.scrollIntoView({ block: 'start' }), 80);
  }
});
</script>

<template>
  <div class="api-page" role="dialog" aria-modal="true" aria-label="游戏资讯与图片 API 文档">
    <header class="api-head">
      <div class="api-head-main">
        <div class="api-kicker">// GAME DATA &amp; IMAGE API</div>
        <h2>二游资讯 · 游戏资讯 / 图片 API <span class="api-ver">v1</span></h2>
        <p class="api-lead">
          WebUI 上每一款游戏、版本与更新时间、卡池角色、活动、生日、官方影像、最新动态，
          以及全部静态图片，都有对应的只读 JSON 端点。<strong>无需鉴权、无需 Key</strong>。
        </p>
      </div>
      <div class="api-head-side">
        <div class="api-chips" v-if="index">
          <span>schema {{ index.schema_version }}</span>
          <span>{{ counts.games ?? '—' }} 游戏</span>
          <span>{{ counts.news ?? '—' }} 资讯</span>
          <span>{{ counts.media ?? '—' }} 影像</span>
          <span>{{ counts.images ?? '—' }} 图片</span>
        </div>
        <button type="button" class="api-close" @click="emit('close')" aria-label="关闭 API 文档">✕</button>
      </div>
    </header>

    <div class="api-body">
      <nav class="api-nav" aria-label="文档目录">
        <button v-for="item in nav" :key="item.id" type="button" @click="go(item.id)">{{ item.label }}</button>
      </nav>

      <main class="api-main">
        <p v-if="loading" class="api-hint">正在读取 index.json / games.json…</p>
        <p v-else-if="error" class="api-warn">
          读取线上 API 失败（{{ error }}）。下面仍展示完整字段说明与内置端点清单，
          线上恢复后刷新即可看到实时计数。
        </p>

        <section id="api-overview" class="doc-section">
          <h3>概览与基址</h3>
          <p class="doc-p">
            全部端点是构建时生成的静态 JSON，本站托管于 <strong>Cloudflare Workers</strong>：
            API、图片与站点<strong>同源</strong>，统一走当前访问源 <code>{{ siteBase }}</code>。
            页面自身从同源 <code>api/v1/</code> 读取；<code>_headers</code> 为 <code>/api/v1/*</code> 与
            <code>/feed.json</code> 设置 <code>Access-Control-Allow-Origin: *</code> 与 5 分钟边缘缓存，
            第三方站点可直接 fetch，不经过任何 GitHub 直连或第三方 CDN 代理。
            构建时未配置 <code>SITE_BASE_URL</code> 时，数据里的地址是根相对路径（<code>/api/v1</code>、<code>/img</code>）；
            配置后为站点绝对地址。下方基址与示例按当前页面的 <code>location.origin</code> 动态拼接。
          </p>
          <ul class="base-list">
            <li>
              <span class="base-tag">API 基址（同源）</span>
              <code>{{ cdnBase }}/</code>
              <button type="button" @click="copy(cdnBase + '/', 'cdn')">{{ copied === 'cdn' ? '已复制' : '复制' }}</button>
            </li>
            <li>
              <span class="base-tag">图片基址（同源）</span>
              <code>{{ imageBase }}/</code>
              <button type="button" @click="copy(imageBase + '/', 'img')">{{ copied === 'img' ? '已复制' : '复制' }}</button>
            </li>
            <li>
              <span class="base-tag">站点</span>
              <code>{{ siteBase }}</code>
            </li>
          </ul>
          <div class="stat-row" v-if="index">
            <div><b>{{ counts.games ?? '—' }}</b><span>款游戏</span></div>
            <div><b>{{ counts.news ?? '—' }}</b><span>条资讯</span></div>
            <div><b>{{ counts.media ?? '—' }}</b><span>条影像</span></div>
            <div><b>{{ counts.images ?? '—' }}</b><span>张图片</span></div>
            <div><b>{{ endpoints.length }}</b><span>个端点</span></div>
            <div><b class="is-time">{{ generated }}</b><span>生成时间（北京时间）</span></div>
          </div>
          <h4>一分钟接入</h4>
          <pre class="doc-code">{{ quickStart }}</pre>
          <button type="button" class="doc-copy" @click="copy(quickStart, 'quick')">{{ copied === 'quick' ? '已复制' : '复制示例代码' }}</button>
          <h4>响应信封</h4>
          <p class="doc-p">除 <code>feed.json</code>（全量镜像）外，所有端点共用同一信封；<code>games/&lt;key&gt;.json</code> 用 <code>game</code> 单对象代替 <code>items</code>。</p>
          <pre class="doc-code">{{ envelopeSample }}</pre>
        </section>

        <section id="api-endpoints" class="doc-section">
          <h3>端点总览</h3>
          <p class="doc-p">
            表格由线上 <code>index.json</code> 自描述生成：路径、内容、条数、完整地址一一对应。
            条数为 <code>null</code> 的是 <code>index</code> 与 <code>feed</code> 镜像。
          </p>
          <div class="table-wrap">
            <table class="doc-table">
              <thead><tr><th>路径</th><th>内容</th><th>条数</th><th>地址</th></tr></thead>
              <tbody>
                <tr v-for="ep in endpoints" :key="ep.path">
                  <td><code>{{ ep.path }}</code></td>
                  <td>{{ ep.description || '—' }}</td>
                  <td class="is-num">{{ ep.count ?? '—' }}</td>
                  <td class="is-url">
                    <code>{{ endpointUrl(ep.path) }}</code>
                    <button type="button" @click="copy(endpointUrl(ep.path), 'ep:' + ep.path)">{{ copied === 'ep:' + ep.path ? '已复制' : '复制' }}</button>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <section id="api-coverage" class="doc-section">
          <h3>数据覆盖（实时）</h3>
          <p class="doc-p">
            下面直接读取 <code>games.json</code> 与 <code>index.json</code>，逐款核对「版本 / 更新时间 / 卡池角色 / 资讯 / 影像」是否都有数据。
            <strong>「更新时间」为空表示上游尚未识别到可靠的版本开始时刻</strong>，不是接口缺失。
          </p>
          <div class="table-wrap">
            <table class="doc-table doc-coverage">
              <thead>
                <tr>
                  <th>游戏</th><th>状态</th><th>当前版本</th><th>更新时间</th>
                  <th>已过</th><th>下个节点</th><th>卡池</th><th>进行中 UP</th>
                  <th>资讯</th><th>影像</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="g in coverage" :key="g.key">
                  <td><code>{{ g.key }}</code><br /><span class="is-name">{{ g.name }}</span></td>
                  <td>{{ g.stage === 'prelaunch' ? '预约中' : '已上线' }}</td>
                  <td class="is-version">{{ g.version }}</td>
                  <td>
                    <template v-if="g.startedAt">{{ fmtDate(g.startedAt) }}</template>
                    <span v-else class="is-muted">未识别</span>
                  </td>
                  <td class="is-num">{{ g.versionDays ?? '—' }} 天</td>
                  <td>
                    <span>{{ g.next }}</span>
                    <span v-if="g.nextAt" class="is-sub">{{ fmtDate(g.nextAt) }}</span>
                  </td>
                  <td class="is-num">{{ g.bannerCount }}</td>
                  <td><span v-if="g.liveChars.length">{{ g.liveChars.join('、') }}</span><span v-else class="is-muted">—</span></td>
                  <td class="is-num">{{ g.newsCount ?? '—' }}</td>
                  <td class="is-num">{{ g.mediaCount ?? '—' }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <section id="api-game" class="doc-section">
          <h3>游戏字段（<code>games.json</code> / <code>games/&lt;key&gt;.json</code>）</h3>
          <p class="doc-p">这一份对象覆盖游戏卡片上的全部静态信息：标识、版本、卡池、活动、生日、信源。</p>
          <h4>标识、厂商与上线状态</h4>
          <table class="doc-table doc-fields">
            <thead><tr><th>字段</th><th>类型</th><th>说明</th></tr></thead>
            <tbody><tr v-for="f in identityFields" :key="f[0]"><td><code>{{ f[0] }}</code></td><td>{{ f[1] }}</td><td>{{ f[2] }}</td></tr></tbody>
          </table>
          <h4>版本、内容与前瞻</h4>
          <table class="doc-table doc-fields">
            <thead><tr><th>字段</th><th>类型</th><th>说明</th></tr></thead>
            <tbody><tr v-for="f in versionFields" :key="f[0]"><td><code>{{ f[0] }}</code></td><td>{{ f[1] }}</td><td>{{ f[2] }}</td></tr></tbody>
          </table>
          <h4>当前活动（<code>events[]</code>）</h4>
          <table class="doc-table doc-fields">
            <thead><tr><th>字段</th><th>类型</th><th>说明</th></tr></thead>
            <tbody><tr v-for="f in eventFields" :key="f[0]"><td><code>{{ f[0] }}</code></td><td>{{ f[1] }}</td><td>{{ f[2] }}</td></tr></tbody>
          </table>
          <h4>角色生日（<code>birthdays[]</code>）</h4>
          <table class="doc-table doc-fields">
            <thead><tr><th>字段</th><th>类型</th><th>说明</th></tr></thead>
            <tbody><tr v-for="f in birthdayFields" :key="f[0]"><td><code>{{ f[0] }}</code></td><td>{{ f[1] }}</td><td>{{ f[2] }}</td></tr></tbody>
          </table>
          <p class="doc-note">空值语义：没有数据时明确写 <code>null</code> 或 <code>[]</code>，不省略键。上游未识别时会出现
            <code>尚未上线</code> / <code>待定档</code> / <code>暂未公布</code> / <code>版本资讯更新中</code> 等哨兵字符串。</p>
        </section>

        <section id="api-version" class="doc-section">
          <h3>版本更新时间</h3>
          <p class="doc-p">
            版本「更新于什么时候」由 <code>current_version_started_at</code> 给出：
            依次取 ① 官方「X 版本将于 … 上线 / 更新」公告时刻 ② 同期卡池开池时间（新游首个版本用游戏上线日），
            再用东八区日历日差算出 <code>current_version_days</code>。它是<strong>最佳可得锚点</strong>，不是官方秒级开服时刻；
            前瞻 / PV / 话题首发日期不会当作版本更新日。活动、快闪、演出、装扮等非版本名也不会被当成版本。
          </p>
          <pre class="doc-code">{{ versionSample }}</pre>
          <p class="doc-note">
            下个版本用 <code>next_version_at</code> 与 <code>days_to_next_version</code>（仅两者同源时才输出天数，日期未公布则为 null）；
            版本未公布时，读真实下个节点 <code>next_node_at</code> / <code>next_node_label</code>（卡池开始或结束）与 <code>days_to_next_node</code>；
            页面第三格会按节点类型显示「距离更新 / 距卡池开启 / 距卡池结束」。
            需要官方精确维护时间时，读 <code>up_banners[].sources[]</code> 里的官方公告链接。
          </p>
        </section>

        <section id="api-banners" class="doc-section">
          <h3>卡池与角色</h3>
          <p class="doc-p">
            <code>up_banners[]</code> 是角色/标准/限定/庆典池，<code>pact_banners[]</code> 是异环「协定棋盘」；
            两者结构相同。UI 会过滤 <code>pool_type === 'weapon'</code>，API 仍原样保留。
            <code>current_up_characters</code> 汇总当期进行中的 UP 角色。
          </p>
          <table class="doc-table doc-fields">
            <thead><tr><th>字段</th><th>类型</th><th>说明</th></tr></thead>
            <tbody><tr v-for="f in bannerFields" :key="f[0]"><td><code>{{ f[0] }}</code></td><td>{{ f[1] }}</td><td>{{ f[2] }}</td></tr></tbody>
          </table>
          <p class="doc-note">卡池角色只取官方公告；没有官方依据时 <code>up_banners</code> 为 <code>[]</code>，不猜角色。
            <code>confidence: low</code> 表示仅单一非官方信源支撑，UI 标「待核实」。</p>
          <pre class="doc-code">{{ bannerSample }}</pre>
          <button type="button" class="doc-copy" @click="copy(bannerSample, 'banner')">{{ copied === 'banner' ? '已复制' : '复制示例代码' }}</button>
        </section>

        <section id="api-images" class="doc-section">
          <h3>静态图片</h3>
          <p class="doc-p">
            图片跟站点同源，字段是「站点主地址 → 兼容 fallback → local」三件套：
            <code>url</code> 为站点地址（<code>/img/xxx.jpg</code>，配置 <code>SITE_BASE_URL</code> 时为站点绝对地址），
            <code>fallback</code> 为兼容保留字段、与 <code>url</code> 相同（不再有第二个托管点），
            <code>local</code> 是相对 docs 根的路径（<code>img/xxx.jpg</code>）。
            未本地化的长尾图保留 B 站原始外链，<code>local</code> 为 <code>null</code>。
          </p>
          <pre class="doc-code">{{ imageSample }}</pre>
          <h4>各实体的图片字段</h4>
          <table class="doc-table doc-fields">
            <thead><tr><th>实体</th><th>字段</th><th>形式</th></tr></thead>
            <tbody><tr v-for="f in imageFields" :key="f[0]"><td>{{ f[0] }}</td><td><code>{{ f[1] }}</code></td><td>{{ f[2] }}</td></tr></tbody>
          </table>
          <h4>图片总索引 <code>images.json</code></h4>
          <p class="doc-p">
            每条记录给出 <code>kind</code>（<code>game_icon</code> / <code>game_preview</code> / <code>media_poster</code> /
            <code>news_image</code> / <code>news_cover</code>）、所属游戏与 <code>usages[]</code>；
            按 <code>url</code> 去重，多处引用会合并。想预加载静态图：筛 <code>local !== null</code>，
            直接用 <code>url</code>，或用 <code>{{ imageBase }}/</code> 加 <code>local</code>（去掉 <code>img/</code> 前缀）。
          </p>
          <div class="inline-actions">
            <button type="button" class="doc-copy" @click="copy(cdnBase + '/images.json', 'images-url')">{{ copied === 'images-url' ? '已复制' : '复制 images.json 地址' }}</button>
            <span class="doc-note">图片文件本身也是同源公开静态资源，可直接按 <code>/img/…</code> 路径取。</span>
          </div>
        </section>

        <section id="api-mapping" class="doc-section">
          <h3>界面区块 ↔ API 对照</h3>
          <p class="doc-p">页面上的每一块分别来自哪个端点、哪些字段，一目了然。</p>
          <div class="table-wrap">
            <table class="doc-table doc-fields">
              <thead><tr><th>页面区块</th><th>端点</th><th>字段</th></tr></thead>
              <tbody><tr v-for="f in mappingRows" :key="f[0]"><td>{{ f[0] }}</td><td><code>{{ f[1] }}</code></td><td>{{ f[2] }}</td></tr></tbody>
            </table>
          </div>
        </section>

        <section id="api-examples" class="doc-section">
          <h3>调用示例</h3>
          <h4>渲染一张游戏卡片</h4>
          <pre class="doc-code">{{ cardSample }}</pre>
          <button type="button" class="doc-copy" @click="copy(cardSample, 'card')">{{ copied === 'card' ? '已复制' : '复制示例代码' }}</button>
          <h4>只要「进行中的卡池 + 角色 + 结束时间」</h4>
          <pre class="doc-code">{{ bannerSample }}</pre>
          <h4>全站最新资讯</h4>
          <pre class="doc-code">const { items } = await fetch(BASE + '/news/latest.json').then(r => r.json());
for (const n of items) console.log(n.published_at, n.game_name, n.title);</pre>
        </section>

        <section id="api-cache" class="doc-section">
          <h3>缓存、体积与限制</h3>
          <ul class="doc-list">
            <li><strong>刷新频率</strong>：GitHub Actions 每天北京时间 09:30 抓取并生成数据，Cloudflare Workers Builds 构建部署；静态文件本身没有服务端逻辑。</li>
            <li><strong>边缘缓存</strong>：<code>_headers</code> 给 <code>/api/v1/*</code> 与 <code>/feed.json</code> 设 <code>Cache-Control: public, max-age=300</code>（5 分钟）与 <code>Access-Control-Allow-Origin: *</code>，<code>/assets/*</code> 一年 immutable；并附带 <code>X-Content-Type-Options: nosniff</code> 等安全头。<code>feed.rss</code> 同为 5 分钟缓存。</li>
            <li><strong>建议缓存</strong>：客户端缓存 30 分钟以上；先读 <code>index.json</code> 的 <code>generated_at</code> 判断是否需要更新。</li>
            <li><strong>体积参考</strong>：<code>news.json</code> ≈ 0.8 MB，<code>images.json</code> ≈ 0.6 MB，<code>games.json</code> ≈ 0.1 MB，
              <code>media.json</code> ≈ 0.1 MB；单款游戏 <code>games/&lt;key&gt;.json</code> ≈ 10 KB，<code>games/&lt;key&gt;/news.json</code> ≈ 30–120 KB。
              只读一款游戏时不要拉 <code>games.json</code> 或 <code>feed.json</code>。</li>
            <li><strong>时间口径</strong>：全部为东八区 ISO（<code>+08:00</code>），<code>generated_at_utc</code> 是唯一 UTC 字段；天数按东八区日历日计算。</li>
            <li><strong>数据完整性</strong>：卡池角色只取官方公告；版本/更新时间可能缺失，用哨兵值 + 可空字段表达，调用方需自行降级。</li>
            <li><strong>服务端接口</strong>：本期不提供服务端接口与鉴权（决策 q11=A / q12=A），只有这份只读静态 API。</li>
          </ul>
          <h4>变更记录</h4>
          <table class="doc-table doc-fields">
            <thead><tr><th>日期</th><th>变更</th></tr></thead>
            <tbody>
              <tr><td>2026-11-26</td><td>API v1 上线：index / news / games / media / birthdays / feed，schema 4</td></tr>
              <tr><td>2026-11-29</td><td>新增 <code>current_version_started_at</code>、<code>next_version_at</code>；新增分游戏 <code>news</code> / <code>media</code> 端点；新增 <code>images.json</code>；<code>index.counts</code> 增加 <code>images</code></td></tr>
              <tr><td>2026-12-27</td><td>资源地址迁到站点同源（Cloudflare Workers）：<code>cdn</code> 改为站点基址 <code>/api/v1</code>、<code>/img</code>（或 <code>SITE_BASE_URL</code> 绝对地址）；所有图片 URL 字段改为站点地址，<code>*_fallback</code> 与主地址相同；不再使用第三方 CDN 或 GitHub 直链</td></tr>
            </tbody>
          </table>
          <p class="doc-foot">完整 Markdown 版：<code>{{ siteBase }}api/README.md</code>（仓库源文件 <code>plans/api-v1-embedding.md</code>，构建时复制到 <code>docs/api/README.md</code> 与 <code>apps/web/public/api/README.md</code>）。</p>
        </section>
      </main>
    </div>
  </div>
</template>

<style scoped>
.api-page {
  position: fixed;
  inset: 0;
  z-index: 60;
  display: flex;
  flex-direction: column;
  background: var(--bg);
  background-image:
    radial-gradient(60rem 28rem at 50% -16rem, rgba(183, 65, 42, .05), transparent 70%);
  background-repeat: no-repeat;
}
.api-head {
  flex: 0 0 auto;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 1rem;
  padding: 1rem 1.4rem .9rem;
  border-bottom: 1px solid var(--border);
  background: rgba(246, 242, 233, .94);
  backdrop-filter: blur(8px);
}
.api-head-main { min-width: 0; }
.api-kicker {
  font-size: .66rem;
  letter-spacing: .18em;
  color: var(--primary);
  font-variant-numeric: tabular-nums;
}
.api-head h2 {
  font-size: 1.12rem;
  margin: .18rem 0 .3rem;
}
.api-ver {
  display: inline-block;
  margin-left: .35rem;
  padding: 0 .4rem;
  border: 1px solid var(--primary-line);
  border-radius: 2rem;
  color: var(--primary);
  font-size: .7rem;
  vertical-align: middle;
}
.api-lead {
  margin: 0;
  max-width: 60rem;
  font-size: .78rem;
  line-height: 1.7;
  color: var(--muted);
}
.api-lead strong { color: var(--fg); font-weight: 600; }
.api-head-side { display: flex; align-items: center; gap: .75rem; flex-shrink: 0; }
.api-chips { display: flex; flex-wrap: wrap; gap: .28rem; justify-content: flex-end; max-width: 26rem; }
.api-chips span {
  padding: .1rem .45rem;
  border: 1px solid var(--border);
  border-radius: 2rem;
  font-size: .68rem;
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}
.api-close {
  width: 2rem; height: 2rem;
  border: 1px solid var(--border);
  border-radius: .5rem;
  background: transparent;
  color: var(--muted);
  font-size: .9rem;
}
.api-close:hover { background: var(--bg-raise); color: var(--fg); }

.api-body {
  flex: 1 1 auto;
  min-height: 0;
  display: grid;
  grid-template-columns: 11.5rem minmax(0, 1fr);
}
.api-nav {
  overflow-y: auto;
  padding: 1rem .7rem 2rem;
  border-right: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  gap: .18rem;
}
.api-nav button {
  text-align: left;
  padding: .38rem .6rem;
  border: 0;
  border-radius: .4rem;
  background: transparent;
  color: var(--muted);
  font-size: .76rem;
  line-height: 1.5;
}
.api-nav button:hover { background: var(--primary-dim); color: var(--primary); }
.api-main {
  overflow-y: auto;
  padding: 1.2rem 1.6rem 4rem;
  scroll-behavior: smooth;
}
.doc-section {
  max-width: 62rem;
  padding: 0 0 1.8rem;
  margin-bottom: 1.4rem;
  border-bottom: 1px solid var(--border);
}
.doc-section:last-child { border-bottom: 0; }
.doc-section h3 {
  font-size: .98rem;
  margin: 0 0 .55rem;
  color: var(--fg);
}
.doc-section h4 {
  font-size: .8rem;
  margin: 1.05rem 0 .4rem;
  color: var(--primary);
  letter-spacing: .02em;
}
.doc-p, .doc-note, .doc-list {
  font-size: .78rem;
  line-height: 1.75;
  color: var(--muted);
}
.doc-p { margin: 0 0 .7rem; }
.doc-note { margin: .55rem 0 0; font-size: .74rem; }
.doc-list { margin: .2rem 0 .8rem; padding-left: 1rem; }
.doc-list li { margin-bottom: .35rem; }
.doc-list li::marker { color: var(--primary); }
.doc-p code, .doc-note code, .doc-list code, .doc-table code {
  color: var(--primary-strong);
  font-size: .92em;
  word-break: break-all;
}
.base-list { list-style: none; padding: 0; margin: 0 0 .8rem; display: grid; gap: .35rem; }
.base-list li { display: flex; align-items: center; gap: .5rem; flex-wrap: wrap; font-size: .76rem; }
.base-tag {
  flex: 0 0 auto;
  padding: .08rem .42rem;
  border: 1px solid var(--border);
  border-radius: 2rem;
  font-size: .68rem;
  color: var(--muted);
}
.base-list code { word-break: break-all; }
.base-list button, .doc-copy, .table-wrap button {
  flex: 0 0 auto;
  padding: .12rem .5rem;
  border: 1px solid var(--border);
  border-radius: .3rem;
  background: transparent;
  color: var(--primary);
  font-size: .68rem;
}
.base-list button:hover, .doc-copy:hover, .table-wrap button:hover { background: var(--primary-dim); }
.stat-row {
  display: flex;
  flex-wrap: wrap;
  gap: .45rem;
  margin: .2rem 0 .9rem;
}
.stat-row div {
  display: flex;
  flex-direction: column;
  gap: .05rem;
  padding: .42rem .7rem;
  min-width: 5.4rem;
  border: 1px solid var(--border);
  border-radius: .5rem;
  background: var(--bg-deep);
}
.stat-row b { font-size: .95rem; color: var(--primary-strong); font-variant-numeric: tabular-nums; }
.stat-row b.is-time { font-size: .72rem; color: var(--fg); }
.stat-row span { font-size: .68rem; color: var(--muted); }
.doc-code {
  margin: .2rem 0 .35rem;
  padding: .7rem .8rem;
  background: var(--bg-deep);
  border: 1px solid var(--border);
  border-radius: .5rem;
  overflow-x: auto;
  font-size: .72rem;
  line-height: 1.65;
  white-space: pre;
  color: var(--fg);
}
.doc-copy { margin-top: .1rem; }
.inline-actions { display: flex; align-items: center; gap: .7rem; flex-wrap: wrap; margin-top: .4rem; }
.table-wrap { overflow-x: auto; margin: .2rem 0 .6rem; border: 1px solid var(--border); border-radius: .5rem; }
.doc-table {
  width: 100%;
  border-collapse: collapse;
  font-size: .75rem;
  min-width: 34rem;
}
.doc-table th, .doc-table td {
  text-align: left;
  padding: .42rem .55rem;
  border-bottom: 1px solid var(--border);
  vertical-align: top;
  line-height: 1.6;
}
.doc-table tbody tr:last-child td { border-bottom: 0; }
.doc-table th {
  font-size: .7rem;
  font-weight: 600;
  color: var(--muted);
  background: var(--bg-deep);
  white-space: nowrap;
}
.doc-table tbody tr:hover { background: rgba(28, 27, 24, .04); }
.doc-table td.is-num { font-variant-numeric: tabular-nums; white-space: nowrap; }
.doc-table td.is-url code { display: inline-block; max-width: 24rem; overflow: hidden; text-overflow: ellipsis; vertical-align: middle; }
.doc-table td.is-url button { margin-left: .4rem; }
.doc-table td.is-name { color: var(--fg); font-size: .74rem; }
.doc-table td.is-version { color: var(--fg); max-width: 12rem; }
.doc-table td.is-muted, .doc-table .is-muted { color: var(--muted-2); }
.doc-table .is-sub { display: block; color: var(--muted-2); font-size: .68rem; }
.doc-coverage { min-width: 64rem; }
.doc-coverage td:nth-child(1) code,
.doc-coverage td:nth-child(2) { white-space: nowrap; }
.doc-fields { min-width: 30rem; }
.api-hint, .api-warn { font-size: .8rem; margin: .2rem 0 1rem; }
.api-hint { color: var(--muted); }
.api-warn { color: #9a5116; }
.doc-foot { font-size: .72rem; color: var(--muted-2); margin-top: 1rem; line-height: 1.6; }

@media (max-width: 860px) {
  .api-head { padding: .8rem .9rem; flex-direction: column; gap: .5rem; }
  .api-head-side { width: 100%; justify-content: space-between; }
  .api-chips { justify-content: flex-start; max-width: none; }
  .api-body { grid-template-columns: 1fr; grid-template-rows: auto minmax(0, 1fr); }
  .api-nav {
    flex-direction: row;
    overflow-x: auto;
    overflow-y: hidden;
    padding: .5rem .6rem;
    border-right: 0;
    border-bottom: 1px solid var(--border);
  }
  .api-nav button { white-space: nowrap; padding: .3rem .55rem; }
  .api-main { padding: .9rem .8rem 3rem; }
  .doc-section { padding-bottom: 1.2rem; }
}
</style>
