<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import type { Game, MediaItem, NewsItem } from './types';
import EventList from './EventList.vue';
import BirthdayList from './BirthdayList.vue';
import { cleanTitle, fmtDate, initials } from './lib/format';
import { publisherOf } from './lib/publishers';
import SmartImage from './components/SmartImage.vue';

const props = withDefaults(defineProps<{
  game: Game;
  /** 由 App 预过滤（契约外增量 props，均带默认值） */
  media?: MediaItem[];
  news?: NewsItem[];
  generatedAt?: string;
}>(), { media: () => [], news: () => [], generatedAt: '' });

const emit = defineEmits<{
  (e: 'play-media', media: MediaItem): void;
  (e: 'show-sources', game: Game): void;
}>();

const isPrelaunch = computed(() => {
  if (props.game.stage) return props.game.stage === 'prelaunch';
  return props.game.download?.available === false;
});

const pub = computed(() => publisherOf(props.game));
const stageLabel = computed(() => (isPrelaunch.value ? '预约中' : '已上线'));

// 官方影像最多展示 10 条：默认一行 5 个封面，可横向滑动看第 6–10 条，点封面弹视频
const mediaList = computed(() => (props.media || []).slice(0, 10));
const newsList = computed(() =>
  (props.news || []).slice(0, 6).map((n) => ({ ...n, displayTitle: cleanTitle(n.title, props.game.game_name) })),
);
const events = computed(() => props.game.events || []);
const birthdays = computed(() => props.game.birthdays || []);

// —— 官方影像横向滑轨：箭头按「一屏」滚动，两端箭头自动禁用；触屏/触控板也能直接横滑 ——
const railEl = ref<HTMLElement | null>(null);
const canPrev = ref(false);
const canNext = ref(false);

function updateRail() {
  const el = railEl.value;
  if (!el) return;
  canPrev.value = el.scrollLeft > 4;
  canNext.value = el.scrollLeft + el.clientWidth < el.scrollWidth - 4;
}
function scrollRail(dir: number) {
  const el = railEl.value;
  if (!el) return;
  el.scrollBy({ left: dir * Math.max(el.clientWidth * 0.92, 240), behavior: 'smooth' });
}
function resetRail() {
  const el = railEl.value;
  if (el) el.scrollLeft = 0;
  nextTick(updateRail);
}
watch(() => props.game.key, resetRail);
watch(mediaList, () => nextTick(updateRail));
onMounted(() => {
  updateRail();
  window.addEventListener('resize', updateRail);
});
onUnmounted(() => window.removeEventListener('resize', updateRail));

const versionContent = computed(() => {
  if (isPrelaunch.value) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of props.game.current_content || []) {
    const text = cleanTitle(raw, props.game.game_name);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    out.push(text);
    if (out.length >= 3) break;
  }
  return out;
});
// 武器池不展示（2026-11-26 决策：没有武器名的半成品一律砍掉，旧 feed 里若还有也在这里过滤）
const banners = computed(() => (props.game.up_banners || []).filter((b) => b.pool_type !== 'weapon'));
// 协定卡池：异环「限定棋盘」走独立字段，避免与角色限定池混在一起
const pactBanners = computed(() => (props.game.pact_banners || []).filter((b) => b.pool_type !== 'weapon'));
// 外观奖池：星布谷地「星海唤舟 / 奇兑」、白银之城「拾星入夜」抽/兑的是外观，没有角色
const curios = computed(() => props.game.seasonal_curios || []);
const official = computed(() => props.game.official_account || null);
const releaseLabel = computed(() => props.game.release?.label || '上线时间待官方公布');

/**
 * 「下个节点」文案：优先官方版本号；版本还没公布时用卡池排期推导的节点
 * （如「本期卡池结束（xxx）」「xxx 开启」），避免整块显示「暂未公布」。
 */
const nextNodeText = computed(() => {
  const version = (props.game.next_version || '').trim();
  const usable = version && version !== '暂未公布' && version !== '待定档' && version !== '—';
  if (usable) return version;
  return props.game.next_node_label || version || '—';
});
const nextNodeDate = computed(() => {
  const version = (props.game.next_version || '').trim();
  const usable = version && version !== '暂未公布' && version !== '待定档' && version !== '—';
  const at = usable
    ? (props.game.next_version_at || props.game.next_node_at)
    : props.game.next_node_at;
  return at ? fmtDate(at) : '';
});
const releaseDays = computed(() => props.game.release?.days_until ?? null);

function sourceCount() {
  return props.game.sources?.length || 0;
}

function daysText(n: number | null | undefined) {
  return n == null ? '时间待公布' : `${n} 天`;
}

function bannerTime(b: { end_at?: string | null; note?: string | null }) {
  if (b.end_at) return '至 ' + fmtDate(b.end_at);
  if (b.note) return b.note;
  return '';
}

/** 多信源卡池 title：列出信源 id（缺失字段时返回空串，不显示 tooltip） */
function bannerSourcesTitle(b: { sources?: Array<{ id?: string; title?: string; name?: string; label?: string } | null> }) {
  const ids = (b.sources || [])
    .map((s) => s?.id || s?.title || s?.name || s?.label || '')
    .filter(Boolean);
  return ids.length ? `信源：${ids.join('、')}` : '';
}
</script>

<template>
  <article
    class="card"
    :class="isPrelaunch ? 'card-prelaunch' : 'card-live'"
    :data-game="game.key"
    :style="{ '--pub': pub.color }"
  >
    <header class="card-header">
      <div class="game-title">
        <div class="game-icon">
          <span aria-hidden="true">{{ initials(game.game_name) }}</span>
          <SmartImage
            v-if="game.icon_url || game.icon_url_fallback || game.icon_url_local"
            :cdn="game.icon_url || ''"
            :fallback="game.icon_url_fallback || ''"
            :local="game.icon_url_local || ''"
            alt=""
          />
        </div>
        <div class="title-main">
          <div class="game-sub">
            <span class="pub-dot" :style="{ background: pub.color }" aria-hidden="true"></span>
            <span class="pub-name">{{ pub.name }}</span>
            <span class="stage-badge" :class="isPrelaunch ? 'is-pre' : 'is-live'">{{ stageLabel }}</span>
          </div>
          <h3 class="game-name">{{ game.game_name }}</h3>
        </div>
      </div>

      <!-- 正式游戏：三项统计 -->
      <div v-if="!isPrelaunch" class="stats">
        <div
          class="stat"
          :title="game.current_version_started_at ? '版本更新于 ' + fmtDate(game.current_version_started_at) + '（北京时间）' : ''"
        >
          <div class="stat-label">当前版本</div>
          <div class="stat-value">{{ game.current_version || '—' }}</div>
        </div>
        <div class="stat">
          <div class="stat-label">下个节点</div>
          <div class="stat-value" :title="nextNodeDate ? '预计 ' + nextNodeDate : ''">{{ nextNodeText }}</div>
        </div>
        <div class="stat" :class="{ 'is-accent': game.days_to_next_version != null }">
          <div class="stat-label">距离更新</div>
          <div class="stat-value">{{ daysText(game.days_to_next_version) }}</div>
        </div>
      </div>

      <!-- 预约游戏：状态条（隐藏统计 / 版本 / 卡池） -->
      <div v-else class="launch-strip">
        <div class="launch-line">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
            <path d="M12 3v12" /><path d="m7 10 5 5 5-5" /><path d="M4 20h16" />
          </svg>
          <span>未开放下载</span>
          <span class="launch-sep">·</span>
          <span class="launch-pill">预约中</span>
        </div>
        <div class="launch-release">
          <span class="launch-release-label">{{ releaseLabel }}</span>
          <span v-if="releaseDays != null" class="launch-release-days">约 {{ releaseDays }} 天后</span>
        </div>
        <a v-if="official?.url" class="official-btn" :href="official.url" target="_blank" rel="noopener">
          官方账号
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
            <path d="M7 17 17 7" /><path d="M9 7h8v8" />
          </svg>
        </a>
      </div>
    </header>

    <div class="card-body">
      <!-- 前瞻（正式游戏） -->
      <div v-if="!isPrelaunch && game.preview_title" class="preview-box">
        <div class="section-title">前瞻</div>
        <a v-if="game.preview_replay_url" :href="game.preview_replay_url" target="_blank" rel="noopener" class="preview-link">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="flex-shrink:0" aria-hidden="true">
            <rect x="2" y="7" width="20" height="14" rx="2" /><path d="m17 2-5 5-5-5" />
          </svg>
          <span class="preview-text">{{ game.preview_title }}</span>
        </a>
        <div v-else class="preview-plain">{{ game.preview_title }}</div>
        <div v-if="game.preview_start_at" class="preview-date">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
            <circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" />
          </svg>
          {{ fmtDate(game.preview_start_at) }}
        </div>
      </div>

      <!-- 官方影像：最多 10 条；一行 5 个封面，横向滑动看后 5 条；点封面直接预览视频 -->
      <div v-if="mediaList.length" class="block media-block">
        <div class="section-head">
          <div class="section-title">
            官方影像
            <span class="section-count">{{ mediaList.length }}</span>
          </div>
          <div v-if="mediaList.length > 5" class="media-nav">
            <span class="rail-hint">左右滑动</span>
            <button type="button" class="rail-btn" :disabled="!canPrev" aria-label="上一组影像" @click="scrollRail(-1)">
              <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path d="m15 5-7 7 7 7" /></svg>
            </button>
            <button type="button" class="rail-btn" :disabled="!canNext" aria-label="下一组影像" @click="scrollRail(1)">
              <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path d="m9 5 7 7-7 7" /></svg>
            </button>
          </div>
        </div>
        <div ref="railEl" class="media-rail" @scroll.passive="updateRail">
          <button
            v-for="m in mediaList"
            :key="m.id"
            type="button"
            class="media-card"
            :title="m.title"
            :aria-label="'播放影像：' + m.title"
            @click="emit('play-media', m)"
          >
            <span class="media-cover">
              <SmartImage
                v-if="m.poster_url || m.poster_url_fallback || m.poster_url_local"
                :cdn="m.poster_url || ''"
                :fallback="m.poster_url_fallback || ''"
                :local="m.poster_url_local || ''"
                alt=""
              />
              <span class="media-play" aria-hidden="true">
                <svg width="9" height="9" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z" /></svg>
              </span>
            </span>
            <span class="media-meta">
              <span class="media-badge">{{ m.category_label }}</span>
              <span class="media-date">{{ fmtDate(m.published_at) }}</span>
              <span v-if="m.duration" class="media-duration">{{ m.duration }}</span>
            </span>
            <span class="media-title">{{ m.title }}</span>
          </button>
        </div>
      </div>

      <!-- 版本内容 -->
      <div v-if="versionContent.length" class="block">
        <div class="section-title">版本内容</div>
        <div class="version-content">
          <span v-for="c in versionContent" :key="c" class="version-chip">{{ c }}</span>
        </div>
      </div>

      <!-- 限定卡池 -->
      <div v-if="!isPrelaunch && banners.length" class="block">
        <div class="section-title">限定卡池</div>
        <div class="banners">
          <div
            v-for="b in banners"
            :key="b.label + (b.characters || []).join('/')"
            class="banner"
            :class="{ 'is-ended': b.status === '已结束', 'is-soon': b.status === '未开始' }"
            :title="bannerSourcesTitle(b)"
          >
            <div class="banner-row">
              <span class="banner-label">{{ b.label }}</span>
              <span v-if="b.pool_type_label" class="banner-type">{{ b.pool_type_label }}</span>
              <span v-if="b.confidence === 'low'" class="banner-pending">待核实</span>
              <span class="banner-chars">
                <span v-for="c in b.characters || []" :key="c" class="char-chip">{{ c }}</span>
              </span>
              <span class="banner-remain">
                <template v-if="b.status === '进行中' && b.days_remaining != null">剩余 {{ b.days_remaining }} 天</template>
                <template v-else-if="b.status === '已结束'">已结束</template>
                <template v-else-if="b.status === '未开始'">{{ b.start_at ? fmtDate(b.start_at) + ' 开始' : '即将开始' }}</template>
                <template v-else>时间待公布</template>
              </span>
            </div>
            <div v-if="bannerTime(b)" class="banner-time">{{ bannerTime(b) }}</div>
          </div>
        </div>
      </div>
      <div v-else-if="!isPrelaunch && (game.current_up_characters || []).length" class="block">
        <div class="section-title">当期推荐</div>
        <div class="up-chars">{{ (game.current_up_characters || []).join('、') }}</div>
      </div>

      <!-- 协定卡池（异环）：有数据才渲染 -->
      <div v-if="!isPrelaunch && pactBanners.length" class="block">
        <div class="section-title">协定卡池</div>
        <div class="banners">
          <div
            v-for="b in pactBanners"
            :key="'pact-' + b.label + (b.characters || []).join('/')"
            class="banner"
            :class="{ 'is-ended': b.status === '已结束', 'is-soon': b.status === '未开始' }"
            :title="bannerSourcesTitle(b)"
          >
            <div class="banner-row">
              <span class="banner-label">{{ b.pool_name || b.label }}</span>
              <span v-if="b.pool_type_label" class="banner-type">{{ b.pool_type_label }}</span>
              <span v-if="b.confidence === 'low'" class="banner-pending">待核实</span>
              <span class="banner-chars">
                <span v-for="c in b.characters || []" :key="c" class="char-chip">{{ c }}</span>
              </span>
              <span class="banner-remain">
                <template v-if="b.status === '进行中' && b.days_remaining != null">剩余 {{ b.days_remaining }} 天</template>
                <template v-else-if="b.status === '已结束'">已结束</template>
                <template v-else-if="b.status === '未开始'">{{ b.start_at ? fmtDate(b.start_at) + ' 开始' : '即将开始' }}</template>
                <template v-else>时间待公布</template>
              </span>
            </div>
            <div v-if="bannerTime(b)" class="banner-time">{{ bannerTime(b) }}</div>
          </div>
        </div>
      </div>

      <!-- 外观奖池（非角色）：星布谷地「星海唤舟 / 奇兑」、白银之城「拾星入夜」 -->
      <div v-if="!isPrelaunch && curios.length" class="block">
        <div class="section-title">外观奖池</div>
        <div class="banners">
          <div
            v-for="c in curios"
            :key="c.id"
            class="banner"
            :class="{ 'is-ended': c.status === '已结束', 'is-soon': c.status === '未开始' }"
            :title="bannerSourcesTitle(c)"
          >
            <div class="banner-row">
              <span class="banner-label">{{ c.kind_label || c.pool_name }}</span>
              <span v-if="c.channel_label" class="banner-type">{{ c.channel_label }}</span>
              <span v-if="c.confidence === 'low'" class="banner-pending">待核实</span>
              <span class="banner-chars">
                <span v-for="it in c.items || [c.pool_name]" :key="it" class="char-chip">{{ it }}</span>
              </span>
              <span class="banner-remain">
                <template v-if="c.status === '进行中' && c.days_remaining != null">剩余 {{ c.days_remaining }} 天</template>
                <template v-else-if="c.status === '已结束'">已结束</template>
                <template v-else-if="c.status === '未开始'">{{ c.start_at ? fmtDate(c.start_at) + ' 开始' : '即将开始' }}</template>
                <template v-else>时间待公布</template>
              </span>
            </div>
            <div v-if="bannerTime(c)" class="banner-time">{{ bannerTime(c) }}</div>
          </div>
        </div>
      </div>

      <!-- 当前活动 / 预热进度 -->
      <EventList :events="events" :stage="isPrelaunch ? 'prelaunch' : 'live'" />

      <!-- 角色生日：无数据整块隐藏 -->
      <BirthdayList :birthdays="birthdays" />

      <!-- 最新动态 -->
      <div v-if="newsList.length" class="block">
        <div class="section-title">
          最新动态
          <span class="section-count">{{ newsList.length }}</span>
        </div>
        <div class="news-list">
          <a v-for="n in newsList" :key="n.id" :href="n.url" target="_blank" rel="noopener" class="news-item">
            <div class="news-top">
              <span class="news-type">{{ n.type === 'video' ? '视频' : n.type === 'forward' ? '转发' : '动态' }}</span>
              <span class="news-date">{{ fmtDate(n.published_at) }}</span>
            </div>
            <div class="news-title">{{ n.displayTitle }}</div>
          </a>
        </div>
      </div>
    </div>

    <footer class="card-footer">
      <span class="footer-time">更新于 {{ generatedAt ? fmtDate(generatedAt) : '—' }}（北京时间）</span>
      <button class="source-btn" type="button" @click="emit('show-sources', game)">
        信源 {{ sourceCount() }} 条 ›
      </button>
    </footer>
  </article>
</template>
