<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import type { Feed, Game, MediaItem, NewsItem, PublisherView } from './types';
import PublisherTabs from './PublisherTabs.vue';
import ApiDocs from './ApiDocs.vue';
import GameCard from './GameCard.vue';
import { buildPublishers, publisherKeyOf } from './lib/publishers';
import { fmtDate } from './lib/format';
import SmartImage from './components/SmartImage.vue';

const ALL_KEY = 'all';
const feed = ref<Feed | null>(null);
const loading = ref(true);
const error = ref('');
const activeMedia = ref<MediaItem | null>(null);
const sourcesFor = ref<Game | null>(null);
const activeTab = ref('mihoyo');
const isDemo = ref(false);
const query = ref('');
const searchEl = ref<HTMLInputElement | null>(null);
// 本项目 API 文档面板（信源整理在 README，这里只讲本站自己的拉取 API）
// 支持 #api / ?api=1 直接打开，便于把文档链接发给别人。
const showApi = ref(typeof location !== 'undefined'
  && (location.hash.startsWith('#api') || new URLSearchParams(location.search).has('api')));

const demoMode = new URLSearchParams(location.search).get('demo') === 'v3';

// public/favicon.svg 在运行时按文档地址解析：
// 构建后为 ./favicon.svg（支持 github.io/<repo>/ 子路径），dev 为 /favicon.svg。
const logoUrl = typeof document === 'undefined' ? './favicon.svg' : new URL('favicon.svg', document.baseURI).href;

async function load() {
  loading.value = true;
  error.value = '';
  try {
    const res = await fetch('./feed.json?t=' + Date.now());
    if (!res.ok) throw new Error(`数据加载失败（HTTP ${res.status}）`);
    const raw = (await res.json()) as Feed;
    if (demoMode) {
      const mod = await import('./data/demo');
      feed.value = mod.applyDemo(raw);
      isDemo.value = true;
    } else {
      feed.value = raw;
      isDemo.value = false;
    }
    ensureTab();
  } catch (e: any) {
    error.value = e?.message || '未知错误';
  } finally {
    loading.value = false;
  }
}

const games = computed<Game[]>(() => feed.value?.data?.games || []);
const publishers = computed(() => buildPublishers(feed.value));

const counts = computed(() => {
  const map: Record<string, number> = {};
  for (const g of games.value) {
    const k = publisherKeyOf(g);
    map[k] = (map[k] || 0) + 1;
  }
  return map;
});

/** 只展示有游戏的厂商，避免空标签页 */
const visiblePublishers = computed(() => publishers.value.filter((p) => (counts.value[p.key] || 0) > 0));
/** 标签栏：全部 + 各厂商（有游戏才显示） */
const tabItems = computed<PublisherView[]>(() => {
  if (!visiblePublishers.value.length) return [];
  return [
    { key: ALL_KEY, name: '全部', color: 'linear-gradient(135deg, #7f9cff, #5ee6d0)', order: 0 },
    ...visiblePublishers.value,
  ];
});
const tabCounts = computed<Record<string, number>>(() => ({ [ALL_KEY]: games.value.length, ...counts.value }));
const activePublisher = computed(() => publishers.value.find((p) => p.key === activeTab.value) || null);

const media = computed<MediaItem[]>(() => feed.value?.media?.items || []);
const news = computed<NewsItem[]>(() => feed.value?.news || []);

function groupBy(items: Array<MediaItem | NewsItem>) {
  const map = new Map<string, any[]>();
  for (const it of items) {
    const keys = new Set<string>();
    if (it.game_key) keys.add('k:' + it.game_key);
    if (it.game_name) keys.add('n:' + it.game_name);
    for (const k of keys) {
      const arr = map.get(k) || [];
      arr.push(it);
      map.set(k, arr);
    }
  }
  return map;
}

const mediaGroups = computed(() => groupBy(media.value));
const newsGroups = computed(() => groupBy(news.value));

function mediaFor(g: Game): MediaItem[] {
  return (mediaGroups.value.get('k:' + g.key) || mediaGroups.value.get('n:' + g.game_name) || []).slice(0, 4);
}
function newsFor(g: Game): NewsItem[] {
  return (newsGroups.value.get('k:' + g.key) || newsGroups.value.get('n:' + g.game_name) || []).slice(0, 6);
}

function searchHaystack(g: Game): string {
  const parts: string[] = [g.game_name, g.key, g.current_version || '', g.next_version || '', g.release?.label || ''];
  for (const list of [g.up_banners || [], g.pact_banners || []]) {
    for (const b of list) parts.push(b.label || '', b.pool_name || '', ...(b.characters || []));
  }
  for (const c of g.seasonal_curios || []) parts.push(c.pool_name || '', c.channel_label || '', ...(c.items || []));
  for (const e of g.events || []) parts.push(e.title || '');
  for (const n of newsFor(g)) parts.push(n.title || '');
  parts.push(...(g.current_up_characters || []));
  return parts.join(' ').toLowerCase();
}

const searching = computed(() => query.value.trim().length > 0);
const activeGames = computed<Game[]>(() => {
  const q = query.value.trim().toLowerCase();
  if (q) return games.value.filter((g) => searchHaystack(g).includes(q));
  if (activeTab.value === ALL_KEY) return games.value;
  return games.value.filter((g) => publisherKeyOf(g) === activeTab.value);
});

const panelTitle = computed(() => {
  const q = query.value.trim();
  if (q) return `搜索「${q}」`;
  if (activeTab.value === ALL_KEY) return '全部游戏';
  return activePublisher.value?.name || '全部游戏';
});
const panelDot = computed(() => {
  if (searching.value) return 'var(--accent-2)';
  if (activeTab.value === ALL_KEY) return 'linear-gradient(135deg, #7f9cff, #5ee6d0)';
  return activePublisher.value?.color || 'var(--accent)';
});

/** 默认 mihoyo；无该厂商时选第一个 */
function ensureTab() {
  const keys = tabItems.value.map((p) => p.key);
  const fromHash = readHash();
  if (fromHash && keys.includes(fromHash)) activeTab.value = fromHash;
  else activeTab.value = keys.includes('mihoyo') ? 'mihoyo' : keys[0] || 'mihoyo';
  syncHash(activeTab.value);
}

function readHash(): string | null {
  const m = /publisher=([\w-]+)/.exec(location.hash || '');
  return m ? m[1] : null;
}

function syncHash(key: string) {
  if (!key) return;
  const next = `${location.pathname}${location.search}#publisher=${key}`;
  if (location.hash !== `#publisher=${key}`) history.replaceState(null, '', next);
}

watch(activeTab, (k) => syncHash(k));

function onHashChange() {
  const key = readHash();
  if (key && tabItems.value.some((p) => p.key === key) && key !== activeTab.value) {
    activeTab.value = key;
  }
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    if (showApi.value) showApi.value = false;
    else if (activeMedia.value) activeMedia.value = null;
    else if (sourcesFor.value) sourcesFor.value = null;
    else if (query.value) query.value = '';
    return;
  }
  if (e.key === '/' && !showApi.value) {
    const t = e.target as HTMLElement | null;
    const tag = t?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || t?.isContentEditable) return;
    e.preventDefault();
    searchEl.value?.focus();
  }
}

onMounted(() => {
  window.addEventListener('hashchange', onHashChange);
  window.addEventListener('keydown', onKeydown);
  load();
});
onUnmounted(() => {
  window.removeEventListener('hashchange', onHashChange);
  window.removeEventListener('keydown', onKeydown);
});

const overview = computed(() => {
  const parts = [`${games.value.length} 款游戏`, `${visiblePublishers.value.length} 家厂商`];
  const generatedAt = feed.value?.generated_at || feed.value?.generated_at_utc;
  if (generatedAt) parts.push(`更新于 ${fmtDate(generatedAt)}（北京时间）`);
  return parts;
});

const heroStats = computed(() => [
  { value: games.value.length, label: '收录游戏', sub: 'GAMES' },
  { value: visiblePublishers.value.length, label: '覆盖厂商', sub: 'PUBLISHERS' },
  { value: media.value.length, label: '官方影像', sub: 'MEDIA' },
  { value: news.value.length, label: '资讯条目', sub: 'NEWS' },
]);
</script>

<template>
  <div class="page">
    <header class="site-header">
      <div class="site-nav">
        <a class="brand" href="./" aria-label="二游资讯首页">
          <span class="brand-mark"><SmartImage :cdn="logoUrl" alt="" /></span>
          <span class="brand-text">
            <span class="brand-name">二游资讯</span>
            <span class="brand-sub">Anime Game Atlas</span>
          </span>
        </a>
        <div class="nav-actions">
          <button class="rss-link api-entry" type="button" @click="showApi = true">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
              <path d="M4 6h16M4 12h10M4 18h7" />
            </svg>
            API 文档
          </button>
          <a class="rss-link" href="./feed.rss" target="_blank" rel="noopener">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
              <path d="M4 11a9 9 0 0 1 9 9" /><path d="M4 4a16 16 0 0 1 16 16" /><circle cx="5" cy="19" r="1" />
            </svg>
            RSS 订阅
          </a>
        </div>
      </div>

      <section class="hero">
        <div class="hero-copy">
          <p class="hero-eyebrow">Nocturne Atlas · 二次元手游情报站</p>
          <h1><span class="grad">二游资讯</span><span class="dot">.</span></h1>
          <p class="hero-lede">
            一站聚合 {{ games.length || '多' }} 款二次元手游的版本节点、限定卡池、当前活动、角色生日与官方影像；
            数据同步自各游戏官方账号与官网，以官方公告为准。
          </p>
          <div class="hero-tags">
            <span v-for="(part, i) in overview" :key="part" class="overview-tag">
              <span class="t-dot" aria-hidden="true"></span>{{ part }}
            </span>
            <span v-if="isDemo" class="overview-tag is-demo">演示数据</span>
          </div>
        </div>
        <div class="hero-stats" aria-label="数据概览">
          <div v-for="s in heroStats" :key="s.label" class="hero-stat">
            <div class="num">{{ s.value }}</div>
            <div class="lab">{{ s.label }}</div>
            <div class="sub">{{ s.sub }}</div>
          </div>
        </div>
      </section>
    </header>

    <div v-if="!loading && !error && visiblePublishers.length" class="controls">
      <PublisherTabs
        v-if="!loading && !error && visiblePublishers.length"
        v-model="activeTab"
        :publishers="tabItems"
        :counts="tabCounts"
      />
      <div class="search-box">
        <span class="search-icon" aria-hidden="true">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <circle cx="11" cy="11" r="7" /><path d="m20 20-3.6-3.6" />
          </svg>
        </span>
        <input
          ref="searchEl"
          v-model="query"
          class="search-input"
          type="search"
          placeholder="搜索游戏 / 角色 / 卡池…（按 / 聚焦）"
          aria-label="搜索游戏、角色或卡池"
          autocomplete="off"
        />
        <button v-if="query" type="button" class="search-clear" aria-label="清空搜索" @click="query = ''">✕</button>
      </div>
    </div>

    <div v-if="loading" class="state">
      <div class="spinner" aria-hidden="true"></div>
      <p>正在连接资讯中枢…</p>
    </div>

    <div v-else-if="error" class="state state-error">
      <h2>数据加载失败</h2>
      <p>{{ error }}</p>
      <button class="retry-btn" type="button" @click="load">重试</button>
    </div>

    <template v-else>
      <section
        class="tabpanel"
        role="tabpanel"
        :id="`panel-${activeTab}`"
        :aria-labelledby="`tab-${activeTab}`"
        tabindex="0"
      >
        <div class="panel-head">
          <h2>
            <span class="panel-dot" :style="{ background: panelDot }" aria-hidden="true"></span>
            {{ panelTitle }}
          </h2>
          <span class="panel-count">{{ activeGames.length }} 款游戏</span>
        </div>

        <div v-if="activeGames.length" class="grid" :class="{ 'is-single': activeGames.length === 1 }">
          <GameCard
            v-for="g in activeGames"
            :key="g.key"
            :game="g"
            :media="mediaFor(g)"
            :news="newsFor(g)"
            :generated-at="feed?.generated_at || feed?.generated_at_utc"
            @play-media="activeMedia = $event"
            @show-sources="sourcesFor = $event"
          />
        </div>
        <div v-else class="empty">{{ searching ? `没有找到与「${query.trim()}」相关的游戏` : '该厂商暂未收录游戏' }}</div>
      </section>

      <div class="footer">
        数据来自各游戏 B 站官方账号与官网 · 仅供玩家参考 · 以官方公告为准 · 更新于 {{ fmtDate(feed?.generated_at || feed?.generated_at_utc) }}（北京时间）
      </div>
    </template>

    <ApiDocs v-if="showApi" @close="showApi = false" />

    <div v-if="activeMedia" class="modal-backdrop" @click.self="activeMedia = null">
      <div class="modal" role="dialog" aria-modal="true" :aria-label="activeMedia.title">
        <div class="modal-header">
          <h3>{{ activeMedia.game_name }} · {{ activeMedia.title }}</h3>
          <button type="button" @click="activeMedia = null" aria-label="关闭">✕</button>
        </div>
        <div class="modal-body">
          <iframe :src="activeMedia.player_url + '&autoplay=1'" allowfullscreen scrolling="no" frameborder="0" :title="activeMedia.title"></iframe>
        </div>
      </div>
    </div>

    <div v-if="sourcesFor" class="modal-backdrop" @click.self="sourcesFor = null">
      <div class="modal modal-sources" role="dialog" aria-modal="true" :aria-label="`${sourcesFor.game_name} 信源`">
        <div class="modal-header">
          <h3>{{ sourcesFor.game_name }} · 信源</h3>
          <button type="button" @click="sourcesFor = null" aria-label="关闭">✕</button>
        </div>
        <div class="sources-body">
          <a v-if="sourcesFor.official_account?.url" class="source-row is-official" :href="sourcesFor.official_account.url" target="_blank" rel="noopener">
            <span class="source-type">官方账号</span>
            <span class="source-title">{{ sourcesFor.official_account.name }} · space/{{ sourcesFor.official_account.mid }} ↗</span>
          </a>
          <a v-for="(s, i) in sourcesFor.sources || []" :key="i" class="source-row" :href="s.url" target="_blank" rel="noopener">
            <span class="source-title">{{ s.title }} ↗</span>
          </a>
          <p v-if="!(sourcesFor.sources || []).length" class="sources-empty">暂无信源记录</p>
        </div>
      </div>
    </div>
  </div>
</template>
