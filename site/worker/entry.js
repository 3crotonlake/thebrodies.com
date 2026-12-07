// The Cloudflare Worker's front door. Requests to /api/... are answered by worker/index.js;
// everything else (the pages, scripts, styles) is served straight from the public/ folder.
import { handle } from './index.js';

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (pathname === '/api' || pathname.startsWith('/api/')) return handle(request, env, ctx);
    return env.ASSETS.fetch(request);
  },
};
