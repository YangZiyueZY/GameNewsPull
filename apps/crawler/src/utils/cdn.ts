// 站点资源地址模型（Cloudflare Workers 同源托管）：
// - 图片与 API 跟站点同源：默认输出根相对路径（/img/x.jpg、/api/v1/...），跟随实际访问源；
// - 设置 SITE_BASE_URL 时输出站点绝对地址（https://<worker>.<subdomain>.workers.dev/img/x.jpg）；
// - 不再生成任何第三方 CDN / GitHub 直链；repoRel() 只负责把旧版数据里残留的旧地址
//   （第三方 CDN / raw / GitHub Pages / 站点绝对地址）归一化成「相对 docs 根」的路径，
//   保证重复构建幂等、旧 feed 迁移后也不会把 GitHub 地址带进新产物。
import { SITE } from '../../config/site.ts';

/** 去掉开头的 ./ 与 /；保留 docs/ 前缀判断权交给 docsRel */
export function assetRel(url: string): string {
  return url.replace(/^\.?\//, '');
}

/** 仓库内 / 站点路径统一成「相对 docs 根」：docs/img/x.jpg → img/x.jpg */
export function docsRel(url: string): string {
  const rel = assetRel(url);
  return rel.startsWith('docs/') ? rel.slice(5) : rel;
}

export function isRemote(url: string | null | undefined): boolean {
  return !!url && /^https?:\/\//i.test(url);
}

/** 站内相对资源（非 http 开头，且不是 data:/blob:） */
export function isLocalAsset(url: string | null | undefined): boolean {
  if (!url) return false;
  if (/^(data|blob):/i.test(url)) return false;
  return !isRemote(url);
}

/** 站点内路径 → 对外地址：未配置 SITE_BASE_URL 时为根相对 /img/x.jpg；配置后为 https://<站点>/img/x.jpg */
export function siteUrl(relPath: string): string {
  const rel = docsRel(relPath).replace(/\/+$/, '');
  if (!rel) return SITE.baseUrl ? SITE.baseUrl + '/' : '/';
  return SITE.baseUrl ? SITE.baseUrl + '/' + rel : '/' + rel;
}

/** 旧版地址识别：只认本仓库产物（repo 名大小写不敏感），避免把第三方图误判为站内资源 */
const LEGACY_CDN_RE = /^https?:\/\/cdn\.jsdelivr\.net\/gh\/([^/]+)\/([^/@]+)@[^/]+\/(.+)$/i;
const LEGACY_RAW_RE = /^https?:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/[^/]+\/(.+)$/i;
const LEGACY_PAGES_RE = /^https?:\/\/([^/]+)\.github\.io\/([^/]+)\/(.+)$/i;

function sameRepo(owner: string | undefined, repo: string | undefined): boolean {
  return !!owner && !!repo
    && owner.toLowerCase() === SITE.owner.toLowerCase()
    && repo.toLowerCase() === SITE.repo.toLowerCase();
}

/**
 * 把任意图片地址归一化成「相对 docs 根」的路径（img/xxx.jpg）。
 * - 站内相对路径 / 根相对路径 / docs/ 前缀：直接归一；
 * - 站点绝对地址（SITE_BASE_URL）：剥掉站点基址；
 * - 旧版第三方 CDN / raw / GitHub Pages 地址（本仓库产物）：剥掉前缀与 ref；
 * - 其它外链（B 站原图等）返回 null。
 */
export function repoRel(url: string | null | undefined): string | null {
  if (!url) return null;
  if (!isRemote(url)) return docsRel(url) || null;

  if (SITE.baseUrl && url.toLowerCase().startsWith(SITE.baseUrl.toLowerCase() + '/')) {
    return docsRel(url.slice(SITE.baseUrl.length + 1)) || null;
  }
  const cdn = LEGACY_CDN_RE.exec(url);
  if (cdn && sameRepo(cdn[1], cdn[2])) return docsRel(cdn[3]) || null;
  const raw = LEGACY_RAW_RE.exec(url);
  if (raw && sameRepo(raw[1], raw[2])) return docsRel(raw[3]) || null;
  const pages = LEGACY_PAGES_RE.exec(url);
  if (pages && sameRepo(pages[1], pages[2])) return docsRel(pages[3]) || null;
  return null;
}

/** 站内图片 → 站点地址；旧版 GitHub/CDN 地址 → 站点地址；外链原样；空值原样 */
export function assetUrl(relOrUrl: string): string {
  if (!relOrUrl) return relOrUrl;
  if (!isRemote(relOrUrl)) return siteUrl(docsRel(relOrUrl));
  const rel = repoRel(relOrUrl);
  return rel ? siteUrl(rel) : relOrUrl;
}

/**
 * 兼容导出：历史调用点（extract/rss.ts）把站内相对路径转成公开地址。
 * 语义已改为「站点地址」：默认根相对 /img/x.jpg，设置 SITE_BASE_URL 后为绝对地址；不再指向第三方 CDN。
 */
export const cdnUrl = assetUrl;
