<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { Game, MediaItem, NewsItem } from './types';
import EventList from './EventList.vue';
import BirthdayList from './BirthdayList.vue';
import { cleanTitle, fmtDate, initials } from './lib/format';
import { publisherOf } from './lib/publishers';
import SmartImage from './components/SmartImage.vue';
import VideoPlayer from './components/VideoPlayer.vue';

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

// 官方影像最多展示 10 条：左侧内嵌播放器（默认停在第一个视频封面，点封面即播）+ 右侧竖排队列
const mediaList = computed(() => (props.media || []).slice(0, 10));
const newsList = computed(() =>
  (props.news || []).slice(0, 6).map((n) => ({ ...n, displayTitle: cleanTitle(n.title, props.game.game_name) })),
);
const events = computed(() => props.game.events || []);
const birthdays = computed(() => props.game.birthdays || []);

// —— 官方影像：左播放器 + 右竖排队列（视频优先走本站 Worker /api/bili/*，失败回退 B 站官方 iframe） ——
type PlayerMode = 'poster' | 'loading' | 'video' | 'iframe';
const currentIndex = ref(0);
const playerMode = ref<PlayerMode>('poster');
const streamUrl = ref('');
const currentMedia = computed<MediaItem | null>(() => mediaList.value[currentIndex.value] || mediaList.value[0] || null);
const playerSrc = computed(() => {
  const m = currentMedia.value;
  if (!m?.player_url) return '';
  return m.player_url.indexOf('?') >= 0 ? m.player_url + '&autoplay=1' : m.player_url + '?autoplay=1';
});
const currentDescription = computed(() => String(currentMedia.value?.description || '').replace(/\s+/g, ' ').trim());
/** 视频 poster：只用站内相对路径（外链图会被 B 站 Referer 拦成 403），没有就不设 */
const posterUrl = computed(() => {
  const m = currentMedia.value;
  if (!m) return '';
  for (const raw of [m.poster_url_local, m.poster_url, m.poster_url_fallback]) {
    const u = String(raw || '').trim();
    if (u && !/^https?:/i.test(u) && !u.startsWith('//')) return u;
  }
  return '';
});

let playSeq = 0;
/**
 * 播放当前视频：先调本站 Worker `/api/bili/play?bvid=...`（Worker 用 Secret 里的 B 站账号 Cookie 解析，
 * 返回带短时签名的同源视频流 → 左侧 <video> 内嵌播放）；Worker 不可用（本地预览 / GitHub Pages /
 * 接口失败）时回退 B 站官方 iframe 播放器，保证任何托管环境都能看。
 */
async function loadPlayback() {
  const m = currentMedia.value;
  if (!m) return;
  const seq = ++playSeq;
  const bvid = String(m.bvid || '').trim();
  streamUrl.value = '';
  if (!bvid) {
    playerMode.value = playerSrc.value ? 'iframe' : 'poster';
    return;
  }
  playerMode.value = 'loading';
  try {
    const res = await fetch('./api/bili/play?bvid=' + encodeURIComponent(bvid), {
      headers: { Accept: 'application/json' },
      cache: 'no-store',
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    if (seq !== playSeq) return;
    if (!data || data.ok !== true || typeof data.stream !== 'string' || !data.stream) throw new Error('no stream');
    streamUrl.value = data.stream;
    playerMode.value = 'video';
  } catch {
    if (seq !== playSeq) return;
    playerMode.value = playerSrc.value ? 'iframe' : 'poster';
  }
}
/** 点右侧队列：切到该视频并立即在左侧播放 */
function selectMedia(i: number) {
  if (i < 0 || i >= mediaList.value.length) return;
  currentIndex.value = i;
  void loadPlayback();
}
/** 点左侧封面：播放当前视频（默认是第一条） */
function playCurrent() {
  void loadPlayback();
}
/** 站内自绘播放器解码/取流失败 → 回退 B 站官方 iframe 播放器 */
function onVideoFallback() {
  playerMode.value = playerSrc.value ? 'iframe' : 'poster';
}
function pad2(n: number): string {
  return n < 10 ? '0' + n : String(n);
}
function resetGallery() {
  playSeq += 1;
  currentIndex.value = 0;
  playerMode.value = 'poster';
  streamUrl.value = '';
}
watch(() => props.game.key, resetGallery);
watch(mediaList, () => {
  if (currentIndex.value >= mediaList.value.length) resetGallery();
});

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
 * 「下个节点」与第三格必须指向同一个目标：
 * - 已公布版本且日期已公布 → 第二格=版本，第三格=距离更新（days 来自 days_to_next_version，与 next_version_at 同源）
 * - 已公布版本但日期未公布（如「5.0版本」）→ 第二格=版本，第三格=时间待公布，不借用卡池天数
 * - 同版本下一期（next_version_kind=phase）→ 第三格=距下期卡池
 * - 版本未公布 → 第二格=卡池排期节点，第三格按节点类型显示「距卡池开启 / 距卡池结束」，天数取 days_to_next_node
 */
const nextTarget = computed(() => {
  const game = props.game as any;
  const rawVersion = String(game.next_version || '').trim();
  const versionUsable = !!rawVersion && rawVersion !== '暂未公布' && rawVersion !== '待定档' && rawVersion !== '—';
  const kind = game.next_version_kind || null;
  const versionAt = game.next_version_at || null;
  const nodeAt = game.next_node_at || null;
  if (versionUsable && versionAt) {
    return {
      text: rawVersion,
      at: versionAt as string,
      days: game.days_to_next_version ?? null,
      daysLabel: kind === 'phase' ? '距下期卡池' : '距离更新',
    };
  }
  if (versionUsable) {
    return {
      text: rawVersion,
      at: '',
      days: null,
      daysLabel: kind === 'phase' ? '距下期卡池' : '距离更新',
    };
  }
  if (nodeAt) {
    return {
      text: game.next_node_label || rawVersion || '—',
      at: nodeAt as string,
      days: game.days_to_next_node ?? null,
      daysLabel: game.next_node_kind === 'pool_start' ? '距卡池开启' : '距卡池结束',
    };
  }
  return { text: rawVersion || '暂未公布', at: '', days: null, daysLabel: '距离更新' };
});
const nextNodeDate = computed(() => (nextTarget.value.at ? fmtDate(nextTarget.value.at) : ''));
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
        <div class="stat" :title="nextNodeDate ? '预计 ' + nextNodeDate : ''">
          <div class="stat-label">下个节点</div>
          <div class="stat-value">{{ nextTarget.text }}</div>
        </div>
        <div class="stat" :class="{ 'is-accent': nextTarget.days != null }">
          <div class="stat-label">{{ nextTarget.daysLabel }}</div>
          <div class="stat-value">{{ daysText(nextTarget.days) }}</div>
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

      <!-- 官方影像：左播放器（默认第一个视频封面，点封面即播）+ 右侧竖排队列；最多 10 条 -->
      <div v-if="mediaList.length && currentMedia" class="block media-block">
        <div class="section-head">
          <div class="section-title">
            官方影像
            <span class="section-count">{{ mediaList.length }}</span>
          </div>
          <span class="media-note">点封面播放 · 右侧切换</span>
        </div>
        <div class="media-split">
          <div class="media-main">
            <div class="media-stage">
              <!-- 站内播放：Worker 用账号 Cookie 解析出 B 站视频流，交给自绘播放器（不用浏览器默认 controls） -->
              <VideoPlayer
                v-if="playerMode === 'video' && streamUrl"
                :key="currentMedia.id"
                :src="streamUrl"
                :poster="posterUrl"
                :title="currentMedia.title"
                :autoplay="true"
                @fallback="onVideoFallback"
              />
              <!-- 回退：Worker 不可用时仍用 B 站官方 iframe 播放器 -->
              <iframe
                v-else-if="playerMode === 'iframe' && playerSrc"
                :key="currentMedia.id"
                :src="playerSrc"
                class="media-iframe"
                allow="autoplay; fullscreen"
                allowfullscreen
                scrolling="no"
                frameborder="0"
                :title="'播放：' + currentMedia.title"
              ></iframe>
              <div v-else-if="playerMode === 'loading'" class="media-loading" role="status" aria-live="polite">
                <span class="spinner" aria-hidden="true"></span>
                <span>正在解析视频…</span>
              </div>
              <button
                v-else
                type="button"
                class="media-poster"
                :aria-label="'播放影像：' + currentMedia.title"
                @click="playCurrent"
              >
                <SmartImage
                  v-if="currentMedia.poster_url || currentMedia.poster_url_fallback || currentMedia.poster_url_local"
                  :cdn="currentMedia.poster_url || ''"
                  :fallback="currentMedia.poster_url_fallback || ''"
                  :local="currentMedia.poster_url_local || ''"
                  alt=""
                />
                <span class="media-play-big" aria-hidden="true">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z" /></svg>
                </span>
                <span class="media-poster-hint">点击播放</span>
              </button>
            </div>
            <div class="media-caption">
              <div class="media-meta">
                <span class="media-index">{{ pad2(currentIndex + 1) }} / {{ pad2(mediaList.length) }}</span>
                <span class="media-badge">{{ currentMedia.category_label }}</span>
                <span class="media-date">{{ fmtDate(currentMedia.published_at) }}</span>
                <span v-if="currentMedia.duration" class="media-duration">{{ currentMedia.duration }}</span>
              </div>
              <a :href="currentMedia.url" target="_blank" rel="noopener" class="media-title">{{ currentMedia.title }}</a>
              <p v-if="currentDescription" class="media-desc">{{ currentDescription }}</p>
            </div>
          </div>
          <div class="media-queue-wrap">
            <div class="media-queue" role="listbox" aria-label="影像播放队列">
              <button
                v-for="(m, i) in mediaList"
                :key="m.id"
                type="button"
                role="option"
                class="queue-item"
                :class="{ 'is-active': i === currentIndex }"
                :aria-selected="i === currentIndex"
                :title="m.title"
                @click="selectMedia(i)"
              >
                <span class="queue-thumb">
                  <SmartImage
                    v-if="m.poster_url || m.poster_url_fallback || m.poster_url_local"
                    :cdn="m.poster_url || ''"
                    :fallback="m.poster_url_fallback || ''"
                    :local="m.poster_url_local || ''"
                    alt=""
                  />
                  <span class="queue-num">{{ pad2(i + 1) }}</span>
                  <span v-if="i === currentIndex" class="queue-playing" aria-hidden="true">
                    <svg width="7" height="7" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z" /></svg>
                  </span>
                </span>
                <span class="queue-info">
                  <span class="queue-title">{{ m.title }}</span>
                  <span class="queue-meta">{{ m.category_label }} · {{ fmtDate(m.published_at) }}<template v-if="m.duration"> · {{ m.duration }}</template></span>
                </span>
              </button>
            </div>
          </div>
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
