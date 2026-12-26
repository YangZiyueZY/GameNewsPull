// 站点与交付配置：站点基址（同源优先）+ 图片体积配额。
// 资源地址模型（v2026-12-27 迁移）：站点长期托管于 Cloudflare Workers（静态资源 Worker），
// API 与图片与站点同源；生成物里不再出现任何第三方 CDN / GitHub 直链。
// - 默认 SITE_BASE_URL 为空：URL 字段输出根相对路径（/img/xxx.jpg、/api/v1/...），跟随访问源；
// - 设置 SITE_BASE_URL=https://<worker>.<subdomain>.workers.dev（或自定义域）时：输出该站点下的绝对地址。
// 优先级：SITE_BASE_URL > 同源根相对路径；不再有任何"回退到 GitHub"的托管点。
export interface SiteConfig {
  /** 仓库 owner / repo：仅用于把旧版数据里的第三方 CDN / GitHub 地址识别并归一化为站内相对路径，不参与生成任何链接 */
  owner: string;
  repo: string;
  /** 站点基址（无尾斜杠）。空串 = 同源根相对；设置 SITE_BASE_URL 后为绝对站点地址 */
  baseUrl: string;
  /** API 静态端点目录（相对仓库根） */
  apiDir: string;
}

/** 规范化站点基址：去空白 / 去尾斜杠；只写主机名时补 https://；空值保持空串（同源相对） */
export function normalizeSiteBase(raw: string | undefined | null): string {
  const v = String(raw ?? '').trim().replace(/\/+$/, '');
  if (!v) return '';
  if (/^https?:\/\//i.test(v)) return v;
  if (v.startsWith('/')) return ''; // 根相对（如 "/"）等价于同源
  return 'https://' + v.replace(/^\/+/, '');
}

export const SITE: SiteConfig = {
  owner: process.env.SITE_OWNER || 'YangZiyueZY',
  repo: process.env.SITE_REPO || 'GameNewsPull',
  baseUrl: normalizeSiteBase(process.env.SITE_BASE_URL),
  apiDir: 'docs/api/v1',
};

/**
 * 图片本地化配额（决策 q13=A）：
 * - 新闻图只下沉最新 N 条资讯、每条最多 M 张；
 * - 全局字节上限，超出后长尾保留 B 站原链并标 external，不再下载。
 */
export const IMAGE_QUOTA = {
  newsMaxItems: Number(process.env.IMAGE_NEWS_MAX_ITEMS || 150),
  imagesPerItem: Number(process.env.IMAGE_PER_ITEM || 2),
  maxBytes: Number(process.env.IMAGE_MAX_BYTES || 200 * 1024 * 1024),
  maxFiles: Number(process.env.IMAGE_MAX_FILES || 4000),
} as const;

/** 站长可读的站点根地址：配置了 SITE_BASE_URL 时是绝对地址（如 https://x.workers.dev/），否则为同源根 "/"（RSS 自链接用） */
export const SITE_URL = (SITE.baseUrl || '') + '/';
