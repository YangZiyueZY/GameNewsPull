// 站点三地址落地：把本地化后的站内相对路径展开成「主字段 / *_fallback / *_local」三件套。
// 迁移后（Cloudflare Workers 同源托管）：
// - 主字段 = 站点地址：默认根相对 /img/x.jpg（跟随访问源），配置 SITE_BASE_URL 时为站点绝对地址；
// - *_fallback = 与主字段相同（向后兼容保留字段：不再有第二个托管点，更不指向 GitHub）；
// - *_local = 相对 docs 根的站内相对路径（img/x.jpg），前端/自托管方按同源根拼地址。
//
// 目录口径（与 utils/cdn.ts 保持一致）：
// - 站内资源一律以 docs 为站点根：img/x.jpg ↔ /img/x.jpg（或 <SITE_BASE_URL>/img/x.jpg）；
// - repoRel() 会把旧版 jsDelivr / raw / GitHub Pages 地址归一回 img/x.jpg，保证旧 feed 重新构建幂等。
//
// 外链（B 站原图、超配额保留的官方链接等不属于本仓库的地址）不动主字段，
// 但仍在资讯条目上打 image_status='external'——前端据此知道「这张图没有本地副本」。
import { repoRel, siteUrl } from './cdn.ts';

export { repoRel } from './cdn.ts';

/** 该地址是否属于本站资源（可安全映射成站点地址） */
export function isRepoAsset(url: string | null | undefined): boolean {
  return repoRel(url) !== null;
}

interface Triple { main: string; fallback: string; local: string; external: boolean }

/**
 * 单地址 → 三件套。
 * 旧版 CDN_PRIMARY 模式已废弃：站点只有「同源」一个托管点（是否输出绝对地址由 SITE_BASE_URL 决定），
 * 环境变量 CDN_PRIMARY / PAGES_BASE / CDN_REF 不再生效。
 */
function tripleOf(url: string): Triple {
  const rel = repoRel(url);
  if (rel === null) return { main: url, fallback: url, local: url, external: true };
  const main = siteUrl(rel);
  return { main, fallback: main, local: rel, external: false };
}

/** 单值字段三件套；返回是否外链（无值或非字符串返回 null） */
export function applyFieldCdn(target: any, field: string): boolean | null {
  const value = target?.[field];
  if (typeof value !== 'string' || !value) return null;
  const t = tripleOf(value);
  target[field] = t.main;
  target[`${field}_fallback`] = t.fallback;
  target[`${field}_local`] = t.local;
  return t.external;
}

/** 数组字段三件套：fallback/local 与主字段等长、同序；返回外链条目数 */
export function applyArrayCdn(target: any, field: string): number {
  const list = target?.[field];
  if (!Array.isArray(list) || list.length === 0) return 0;
  const triples = list.map((u: unknown) => (typeof u === 'string' && u ? tripleOf(u) : null));
  target[field] = triples.map((t, i) => t?.main ?? list[i]);
  target[`${field}_fallback`] = triples.map((t, i) => t?.fallback ?? list[i]);
  target[`${field}_local`] = triples.map((t, i) => t?.local ?? list[i]);
  return triples.filter(t => t?.external).length;
}

export interface ApplyCdnStats {
  /** 处理过的字段个数（含数组字段） */
  fields: number;
  /** 外链地址个数 */
  external: number;
  /** 被打上 image_status='external' 的资讯条数 */
  external_news: number;
}

/**
 * 给整份 feed 补上站点三地址（原地修改并返回 feed，与 localizeImages 的用法保持一致）。
 * 幂等：重复调用结果不变（站点地址 / 旧版地址都会被 repoRel 还原成相对路径再重新展开）。
 */
export function applyCdn(feed: any): any {
  applyCdnWithStats(feed);
  return feed;
}

/** 同 applyCdn，额外返回统计（供调用方写 health / 日志） */
export function applyCdnWithStats(feed: any, stats: ApplyCdnStats = { fields: 0, external: 0, external_news: 0 }): ApplyCdnStats {
  for (const g of feed?.data?.games ?? []) {
    const iconExternal = applyFieldCdn(g, 'icon_url');
    if (iconExternal !== null) { stats.fields += 1; if (iconExternal) stats.external += 1; }
    const hasPreview = Array.isArray(g?.preview_images) && g.preview_images.length > 0;
    const previewExternal = applyArrayCdn(g, 'preview_images');
    if (hasPreview) { stats.fields += 1; stats.external += previewExternal; }
  }

  for (const m of feed?.media?.items ?? []) {
    const posterExternal = applyFieldCdn(m, 'poster_url');
    if (posterExternal !== null) { stats.fields += 1; if (posterExternal) stats.external += 1; }
  }

  for (const n of feed?.news ?? []) {
    const hasImages = Array.isArray(n?.images) && n.images.length > 0;
    const imagesExternal = applyArrayCdn(n, 'images');
    if (hasImages) { stats.fields += 1; stats.external += imagesExternal; }
    const coverExternal = applyFieldCdn(n, 'cover');
    if (coverExternal !== null) { stats.fields += 1; if (coverExternal) stats.external += 1; }
    // 一条资讯只要有一张图没本地化，就整体标 external：前端不再尝试站内变体
    if (imagesExternal > 0 || coverExternal === true) {
      n.image_status = 'external';
      stats.external_news += 1;
    }
  }
  return stats;
}
