// Entry point. `/mcp` is the MCP endpoint (bearer token, see src/auth.ts); everything else is the
// public redirect plus the token-guarded REST API in src/index.ts.

import type { Env } from './env.ts';
import { principalFromRequest } from './auth.ts';
import { app } from './index.ts';
import { handleMcp } from './routes/mcp.ts';
import { configureOwned } from './core/url.ts';
import { runMaintenance } from './db/retention.ts';

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    configureOwned(env.OWNED_HOSTS ?? '');
    const path = new URL(req.url).pathname.replace(/\/+$/, '');
    if (path === '/mcp') {
      const principal = principalFromRequest(req, env);
      if (principal.kind === 'public') {
        return new Response(JSON.stringify({ error: 'unauthorized', message: 'Send Authorization: Bearer <READ_TOKEN or WRITE_TOKEN>.' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json', 'WWW-Authenticate': 'Bearer' },
        });
      }
      return handleMcp(req, env, principal);
    }
    return app.fetch(req, env, ctx);
  },

  // Daily cron (wrangler.jsonc `triggers.crons`): spent salts and 24-month retention. Idempotent.
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(runMaintenance(env.DB, new Date()).then(() => undefined).catch((e) => console.error('maintenance', String(e))));
  },
} satisfies ExportedHandler<Env>;
