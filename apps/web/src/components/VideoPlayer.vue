<script setup lang="ts">
// 自绘视频播放器（纸 · 墨 · 朱主题）：不显示浏览器默认 controls，
// 提供播放/暂停、可拖拽进度条（含缓冲）、时间、音量/静音、全屏、键盘快捷键与自动隐藏控制条。
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';

const props = withDefaults(defineProps<{
  src: string;
  poster?: string;
  title?: string;
  autoplay?: boolean;
}>(), { poster: '', title: '', autoplay: true });

const emit = defineEmits<{ (e: 'fallback', reason?: string): void }>();

const rootEl = ref<HTMLElement | null>(null);
const videoEl = ref<HTMLVideoElement | null>(null);

const playing = ref(false);
const ended = ref(false);
const waiting = ref(true);
const muted = ref(false);
const volume = ref(1);
const duration = ref(0);
const currentTime = ref(0);
const bufferedPct = ref(0);
const fullscreen = ref(false);
const controlsVisible = ref(true);
const seeking = ref(false);
const hoverTime = ref<number | null>(null);

const HIDE_DELAY = 2600;
let hideTimer: number | null = null;
let dragPointerId: number | null = null;

const progressPct = computed(() => (duration.value > 0 ? Math.min(100, Math.max(0, (currentTime.value / duration.value) * 100)) : 0));
const hoverPct = computed(() => (duration.value > 0 && hoverTime.value !== null ? Math.min(100, Math.max(0, (hoverTime.value / duration.value) * 100)) : 0));

function fmtTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m);
  return (h > 0 ? h + ':' : '') + mm + ':' + String(s).padStart(2, '0');
}

function clearHideTimer() {
  if (hideTimer !== null) {
    window.clearTimeout(hideTimer);
    hideTimer = null;
  }
}
function showControls() {
  controlsVisible.value = true;
  clearHideTimer();
  if (playing.value && !seeking.value && !waiting.value) {
    hideTimer = window.setTimeout(() => {
      if (playing.value && !seeking.value && !waiting.value) controlsVisible.value = false;
    }, HIDE_DELAY);
  }
}
function playVideo() {
  const v = videoEl.value;
  if (!v) return;
  const p = v.play();
  if (p && typeof p.catch === 'function') p.catch(() => { playing.value = false; });
}
function togglePlay() {
  const v = videoEl.value;
  if (!v) return;
  if (v.paused || v.ended) {
    if (v.ended) v.currentTime = 0;
    playVideo();
  } else {
    v.pause();
  }
  showControls();
}
function onPlay() {
  playing.value = true;
  ended.value = false;
  showControls();
}
function onPause() {
  playing.value = false;
  if (!ended.value) {
    controlsVisible.value = true;
    clearHideTimer();
  }
}
function onEnded() {
  ended.value = true;
  playing.value = false;
  waiting.value = false;
  controlsVisible.value = true;
  clearHideTimer();
}
function onWaiting() {
  waiting.value = true;
  controlsVisible.value = true;
}
function onPlaying() {
  waiting.value = false;
  playing.value = true;
  showControls();
}
function onCanPlay() {
  waiting.value = false;
}
function onTimeUpdate() {
  const v = videoEl.value;
  if (!v) return;
  currentTime.value = v.currentTime;
  ended.value = v.ended;
  updateBuffered();
}
function onDurationChange() {
  const v = videoEl.value;
  if (!v) return;
  duration.value = Number.isFinite(v.duration) ? v.duration : 0;
}
function updateBuffered() {
  const v = videoEl.value;
  if (!v || !duration.value) {
    bufferedPct.value = 0;
    return;
  }
  let end = 0;
  for (let i = 0; i < v.buffered.length; i += 1) end = Math.max(end, v.buffered.end(i));
  bufferedPct.value = Math.min(100, Math.max(0, (end / duration.value) * 100));
}
function onError() {
  emit('fallback', 'media_error');
}
function seekTo(seconds: number) {
  const v = videoEl.value;
  if (!v || !Number.isFinite(duration.value) || duration.value <= 0) return;
  const next = Math.min(Math.max(0, seconds), duration.value);
  v.currentTime = next;
  currentTime.value = next;
  ended.value = false;
  showControls();
}
function ratioFromPointer(e: PointerEvent): number {
  const track = (e.currentTarget as HTMLElement) || null;
  const host = (track?.querySelector('.vp-track') as HTMLElement | null) || track;
  if (!host) return 0;
  const rect = host.getBoundingClientRect();
  if (rect.width <= 0) return 0;
  return Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
}
function onTrackDown(e: PointerEvent) {
  if (e.button !== undefined && e.button !== 0) return;
  const v = videoEl.value;
  if (!v || duration.value <= 0) return;
  e.preventDefault();
  seeking.value = true;
  dragPointerId = e.pointerId;
  try { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); } catch { /* ignore */ }
  seekTo(ratioFromPointer(e) * duration.value);
  clearHideTimer();
}
function onTrackMove(e: PointerEvent) {
  if (duration.value <= 0) return;
  const ratio = ratioFromPointer(e);
  hoverTime.value = ratio * duration.value;
  if (seeking.value) seekTo(ratio * duration.value);
}
function onTrackUp(e: PointerEvent) {
  if (!seeking.value) return;
  seeking.value = false;
  dragPointerId = null;
  try { (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId); } catch { /* ignore */ }
  showControls();
}
function onTrackLeave() {
  if (!seeking.value) hoverTime.value = null;
}
function toggleMute() {
  const v = videoEl.value;
  if (!v) return;
  v.muted = !v.muted;
  if (!v.muted && v.volume === 0) {
    v.volume = 0.6;
    volume.value = 0.6;
  }
  muted.value = v.muted;
  showControls();
}
function onVolumeInput(e: Event) {
  const v = videoEl.value;
  if (!v) return;
  const next = Math.min(1, Math.max(0, Number((e.target as HTMLInputElement).value)));
  v.volume = next;
  volume.value = next;
  v.muted = next === 0;
  muted.value = v.muted;
}
function onVolumeChange() {
  const v = videoEl.value;
  if (!v) return;
  muted.value = v.muted;
  if (v.volume > 0) volume.value = v.volume;
}
function toggleFullscreen() {
  const el = rootEl.value as (HTMLElement & { webkitRequestFullscreen?: () => Promise<void> | void }) | null;
  if (!el) return;
  if (document.fullscreenElement === el) {
    void document.exitFullscreen?.();
  } else if (document.fullscreenElement) {
    void document.exitFullscreen?.();
  } else if (el.requestFullscreen) {
    const p = el.requestFullscreen();
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } else if (el.webkitRequestFullscreen) {
    el.webkitRequestFullscreen();
  }
  showControls();
}
function onFullscreenChange() {
  const el = rootEl.value;
  fullscreen.value = !!el && document.fullscreenElement === el;
  showControls();
}
function onRootPointerMove() {
  if (controlsVisible.value && hideTimer === null && playing.value) {
    // 已显示且计时器还在 → 重新计时，保证鼠标持续移动时不会消失
    clearHideTimer();
    hideTimer = window.setTimeout(() => {
      if (playing.value && !seeking.value && !waiting.value) controlsVisible.value = false;
    }, HIDE_DELAY);
    return;
  }
  showControls();
}
function onRootPointerDown() {
  showControls();
}
function onVideoClick() {
  togglePlay();
}
function onDblClick(e: MouseEvent) {
  const target = e.target as HTMLElement | null;
  if (target && target.closest('button, input, .vp-controls')) return;
  toggleFullscreen();
}
function onKeydown(e: KeyboardEvent) {
  const target = e.target as HTMLElement | null;
  if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
  switch (e.key) {
    case ' ':
    case 'k':
    case 'K':
      e.preventDefault();
      togglePlay();
      break;
    case 'ArrowLeft':
      e.preventDefault();
      seekTo(currentTime.value - 5);
      break;
    case 'ArrowRight':
      e.preventDefault();
      seekTo(currentTime.value + 5);
      break;
    case 'ArrowUp':
      e.preventDefault();
      setVolume(Math.min(1, (muted.value ? 0 : volume.value) + 0.1));
      break;
    case 'ArrowDown':
      e.preventDefault();
      setVolume(Math.max(0, (muted.value ? 0 : volume.value) - 0.1));
      break;
    case 'm':
    case 'M':
      e.preventDefault();
      toggleMute();
      break;
    case 'f':
    case 'F':
      e.preventDefault();
      toggleFullscreen();
      break;
    case 'Home':
      e.preventDefault();
      seekTo(0);
      break;
    case 'End':
      e.preventDefault();
      seekTo(duration.value);
      break;
    case 'Escape':
      if (document.fullscreenElement) {
        e.preventDefault();
        void document.exitFullscreen?.();
      }
      break;
    default:
      break;
  }
}
function setVolume(next: number) {
  const v = videoEl.value;
  if (!v) return;
  const val = Math.min(1, Math.max(0, Math.round(next * 100) / 100));
  v.volume = val;
  v.muted = val === 0;
  volume.value = val;
  muted.value = v.muted;
  showControls();
}

onMounted(() => {
  document.addEventListener('fullscreenchange', onFullscreenChange);
  const v = videoEl.value;
  if (v && props.autoplay) {
    // autoplay 失败（浏览器策略）时保持「暂停 + 大播放按钮」状态即可
    const p = v.play();
    if (p && typeof p.catch === 'function') p.catch(() => { playing.value = false; });
  }
});
onBeforeUnmount(() => {
  clearHideTimer();
  document.removeEventListener('fullscreenchange', onFullscreenChange);
});
watch(() => props.src, () => {
  currentTime.value = 0;
  duration.value = 0;
  bufferedPct.value = 0;
  ended.value = false;
  playing.value = false;
  waiting.value = true;
  controlsVisible.value = true;
  hoverTime.value = null;
});
</script>

<template>
  <div
    ref="rootEl"
    class="vp"
    :class="{ 'is-playing': playing, 'is-idle': !controlsVisible, 'is-ended': ended, 'is-fullscreen': fullscreen }"
    tabindex="0"
    role="group"
    :aria-label="title ? '视频播放器：' + title : '视频播放器'"
    @pointermove.passive="onRootPointerMove"
    @pointerdown="onRootPointerDown"
    @keydown="onKeydown"
    @dblclick="onDblClick"
  >
    <video
      ref="videoEl"
      class="vp-video"
      :src="src"
      :poster="poster || undefined"
      playsinline
      preload="metadata"
      :autoplay="autoplay"
      @click="onVideoClick"
      @play="onPlay"
      @pause="onPause"
      @ended="onEnded"
      @timeupdate="onTimeUpdate"
      @durationchange="onDurationChange"
      @loadedmetadata="onDurationChange"
      @progress="updateBuffered"
      @waiting="onWaiting"
      @playing="onPlaying"
      @canplay="onCanPlay"
      @volumechange="onVolumeChange"
      @error="onError"
    ></video>

    <div v-if="waiting && !ended" class="vp-buffering" role="status" aria-label="缓冲中">
      <span class="vp-spinner" aria-hidden="true"></span>
    </div>

    <button
      v-if="!playing && !waiting"
      type="button"
      class="vp-bigplay"
      :aria-label="ended ? '重播' : '播放'"
      @click.stop="togglePlay"
    >
      <svg v-if="ended" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M3 12a9 9 0 1 0 2.8-6.5" /><path d="M3 4v5h5" />
      </svg>
      <svg v-else width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.2v13.6L19 12z" /></svg>
    </button>

    <div class="vp-controls" :class="{ 'is-visible': controlsVisible }" @pointerdown.stop>
      <div
        class="vp-progress"
        :class="{ 'is-dragging': seeking }"
        role="slider"
        tabindex="0"
        aria-label="播放进度"
        :aria-valuemin="0"
        :aria-valuemax="Math.round(duration)"
        :aria-valuenow="Math.floor(currentTime)"
        :aria-valuetext="fmtTime(currentTime) + ' / ' + (duration ? fmtTime(duration) : '--:--')"
        @pointerdown="onTrackDown"
        @pointermove="onTrackMove"
        @pointerup="onTrackUp"
        @pointercancel="onTrackUp"
        @pointerleave="onTrackLeave"
      >
        <div class="vp-track">
          <div class="vp-buffered" :style="{ width: bufferedPct + '%' }"></div>
          <div class="vp-played" :style="{ width: progressPct + '%' }"></div>
          <span v-if="hoverTime !== null" class="vp-hoverline" :style="{ left: hoverPct + '%' }"></span>
          <span class="vp-thumb" :style="{ left: progressPct + '%' }"></span>
        </div>
      </div>
      <div class="vp-bar">
        <button type="button" class="vp-btn vp-btn-play" :aria-label="playing ? '暂停' : '播放'" @click.stop="togglePlay">
          <svg v-if="playing" width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6.5" y="5" width="4" height="14" rx="1" /><rect x="13.5" y="5" width="4" height="14" rx="1" /></svg>
          <svg v-else width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.2v13.6L19 12z" /></svg>
        </button>
        <div class="vp-time"><span>{{ fmtTime(currentTime) }}</span><span class="vp-time-sep">/</span><span>{{ duration ? fmtTime(duration) : '--:--' }}</span></div>
        <span class="vp-spacer"></span>
        <div class="vp-volume">
          <button type="button" class="vp-btn" :aria-label="muted ? '取消静音' : '静音'" @click.stop="toggleMute">
            <svg v-if="muted || volume === 0" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9.5h3.2L12 5.5v13l-4.8-4H4z" fill="currentColor" stroke="none" /><path d="m16 9.5 4.5 5M20.5 9.5l-4.5 5" /></svg>
            <svg v-else-if="volume < 0.5" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9.5h3.2L12 5.5v13l-4.8-4H4z" fill="currentColor" stroke="none" /><path d="M15.5 9.2a3.6 3.6 0 0 1 0 5.6" /></svg>
            <svg v-else width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9.5h3.2L12 5.5v13l-4.8-4H4z" fill="currentColor" stroke="none" /><path d="M15.5 9.2a3.6 3.6 0 0 1 0 5.6" /><path d="M18.2 6.8a7.2 7.2 0 0 1 0 10.4" /></svg>
          </button>
          <input class="vp-vol" type="range" min="0" max="1" step="0.02" :value="muted ? 0 : volume" aria-label="音量" @input="onVolumeInput" />
        </div>
        <button type="button" class="vp-btn" :aria-label="fullscreen ? '退出全屏' : '全屏'" @click.stop="toggleFullscreen">
          <svg v-if="fullscreen" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" /></svg>
          <svg v-else width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" /></svg>
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.vp {
  --vp-ink: #1c1b18;
  --vp-paper: #f6efe0;
  --vp-accent: #e2684b;
  position: absolute;
  inset: 0;
  z-index: 1;
  overflow: hidden;
  background: #0b0a08;
  outline: none;
  user-select: none;
  -webkit-user-select: none;
}
.vp:focus-visible { box-shadow: inset 0 0 0 2px rgba(226, 104, 75, .9); }
.vp-video { position: absolute; inset: 0; display: block; width: 100%; height: 100%; object-fit: contain; background: #000; cursor: pointer; }
.vp-bigplay { position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%); z-index: 3; width: 56px; height: 56px; border-radius: 50%; border: 1px solid rgba(28, 27, 24, .18); background: rgba(251, 248, 241, .93); color: var(--vp-ink); display: flex; align-items: center; justify-content: center; cursor: pointer; box-shadow: 0 10px 30px rgba(0, 0, 0, .45); transition: transform .2s ease, background .2s ease; }
.vp-bigplay:hover { transform: translate(-50%, -50%) scale(1.07); background: #fff; }
.vp-bigplay:focus-visible { outline: 2px solid var(--vp-accent); outline-offset: 3px; }
.vp-buffering { position: absolute; inset: 0; z-index: 2; display: flex; align-items: center; justify-content: center; background: rgba(10, 9, 7, .18); pointer-events: none; }
.vp-spinner { width: 32px; height: 32px; border-radius: 50%; border: 2px solid rgba(251, 248, 241, .28); border-top-color: #f4ecdb; animation: vp-spin .8s linear infinite; }
@keyframes vp-spin { to { transform: rotate(360deg); } }
.vp-controls { position: absolute; left: 0; right: 0; bottom: 0; z-index: 4; padding: 30px 12px 8px; background: linear-gradient(180deg, rgba(10, 9, 7, 0) 0%, rgba(10, 9, 7, .68) 52%, rgba(10, 9, 7, .92) 100%); opacity: 0; pointer-events: none; transition: opacity .2s ease; }
.vp-controls.is-visible { opacity: 1; }
/* 只有进度条与按钮栏接收点击，渐变遮罩区域可穿透到视频（点画面 = 播放/暂停） */
.vp-controls.is-visible .vp-progress, .vp-controls.is-visible .vp-bar { pointer-events: auto; }
.vp.is-idle .vp-controls { opacity: 0; }
.vp.is-idle { cursor: none; }
.vp-progress { padding: 7px 0 9px; cursor: pointer; touch-action: none; outline: none; }
.vp-track { position: relative; height: 4px; border-radius: 999px; background: rgba(248, 242, 228, .24); transition: height .15s ease; }
.vp-progress:hover .vp-track, .vp-progress.is-dragging .vp-track, .vp-progress:focus-visible .vp-track { height: 6px; }
.vp-buffered { position: absolute; left: 0; top: 0; bottom: 0; border-radius: inherit; background: rgba(248, 242, 228, .27); }
.vp-played { position: absolute; left: 0; top: 0; bottom: 0; border-radius: inherit; background: linear-gradient(90deg, #e6d4b1, #f8f1e0); }
.vp-hoverline { position: absolute; top: -3px; bottom: -3px; width: 1px; background: rgba(251, 248, 241, .55); pointer-events: none; }
.vp-thumb { position: absolute; top: 50%; width: 11px; height: 11px; margin-left: -5.5px; border-radius: 50%; background: #fbf6ea; box-shadow: 0 1px 6px rgba(0, 0, 0, .5); transform: translateY(-50%) scale(.6); opacity: 0; transition: opacity .15s ease, transform .15s ease; pointer-events: none; }
.vp-progress:hover .vp-thumb, .vp-progress.is-dragging .vp-thumb, .vp-progress:focus-visible .vp-thumb { opacity: 1; transform: translateY(-50%) scale(1); }
.vp-bar { display: flex; align-items: center; gap: 6px; }
.vp-btn { display: inline-flex; align-items: center; justify-content: center; width: 30px; height: 30px; padding: 0; border: 0; border-radius: 6px; background: transparent; color: #f6efe0; cursor: pointer; transition: background .15s ease, color .15s ease; }
.vp-btn:hover { background: rgba(251, 248, 241, .14); color: #fff; }
.vp-btn:focus-visible { outline: 2px solid var(--vp-accent); outline-offset: 1px; }
.vp-btn-play { width: 32px; height: 32px; border-radius: 50%; background: rgba(251, 248, 241, .93); color: var(--vp-ink); margin-right: 2px; }
.vp-btn-play:hover { background: #fff; color: var(--vp-ink); }
.vp-time { display: inline-flex; align-items: center; gap: 4px; font-family: var(--font-num, Georgia, serif); font-size: .68rem; font-variant-numeric: tabular-nums; color: #f2ead8; white-space: nowrap; }
.vp-time-sep { opacity: .5; }
.vp-spacer { flex: 1 1 auto; }
.vp-volume { display: inline-flex; align-items: center; gap: 2px; }
.vp-vol { width: 62px; height: 18px; accent-color: #ecd9b6; cursor: pointer; }
.vp.is-fullscreen .vp-controls { padding: 36px 20px 16px; }
.vp.is-fullscreen .vp-bigplay { width: 66px; height: 66px; }
@media (max-width: 760px) {
  .vp-controls { padding: 22px 8px 6px; }
  .vp-vol { width: 46px; }
  .vp-bigplay { width: 48px; height: 48px; }
  .vp-btn { width: 28px; height: 28px; }
  .vp-time { font-size: .64rem; }
}
@media (prefers-reduced-motion: reduce) {
  .vp-spinner { animation-duration: .001ms; }
  .vp-controls, .vp-bigplay, .vp-track, .vp-thumb { transition-duration: .001ms; }
}
</style>
