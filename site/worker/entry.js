// The Cloudflare Worker's front door. Requests to /api/... are answered by worker/index.js,
// photos and videos at /images/... come from the R2 bucket, and everything else (the pages,
// scripts, styles) is served straight from the public/ folder.
import { handle } from './index.js';
import { serveImage } from './storage.js';

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (pathname === '/api' || pathname.startsWith('/api/')) return handle(request, env, ctx);
    if (pathname.startsWith('/images/')) return serveImage(request, env);
    return env.ASSETS.fetch(request);
  },
};
