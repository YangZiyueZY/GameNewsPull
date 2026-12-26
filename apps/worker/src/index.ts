// Cloudflare Worker 入口（wrangler.jsonc: main = apps/worker/src/index.ts）。
//
// 注意：模块 Worker 的入口模块里每个导出都会被 workerd 当作 entrypoint（必须是函数或 ExportedHandler），
// 所以这里只导出 default { fetch } 与函数；常量、类型和其余实现放在 ./bili.ts。
//  · default.fetch  → 线上 Worker 入口（捕获异常，不泄露内部信息/Cookie）
//  · handleRequest / buildStreamPath → node:test 可直接 import 的核心函数（tests/worker-bili.test.ts）
import { handleRequest } from './bili.ts';
import type { Env } from './bili.ts';

export { handleRequest, buildStreamPath } from './bili.ts';
export type { AssetsFetcher, Env, FetchLike, StreamLinkOptions, WorkerDeps } from './bili.ts';

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      return await handleRequest(request, env);
    } catch {
      // 兜底：不把内部异常（可能含上游 URL/头部）暴露给客户端；也不记录 Cookie
      return new Response(JSON.stringify({ ok: false, error: { code: 'internal_error', message: '服务内部错误' } }), {
        status: 500,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }
  },
};
