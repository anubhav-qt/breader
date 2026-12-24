import type { Context } from 'hono';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { isPublicPath } from '@breader/shared';
import type { AppEnv, Deps } from './context.ts';
import { noteWrite, onlyPrimary } from './db/reads.ts';
import { isRedis } from './lib/cache.ts';
import { neverKept, onError } from './lib/errors.ts';
import { atMost, clientIp, sameOriginWrites, USUAL_BYTES } from './lib/http.ts';
import { jsonOnly } from './lib/media.ts';
import { log } from './log.ts';
import { accountRoutes } from './routes/account.ts';
import { adminRoutes } from './routes/admin.ts';
import { aiRoutes } from './routes/ai.ts';
import { extensionRoutes } from './routes/extensions.ts';
import { feedbackRoutes } from './routes/feedback.ts';
import { fileRoutes } from './routes/files.ts';
import { healthRoutes } from './routes/health.ts';
import { keysRoutes } from './routes/keys.ts';
import { libraryRoutes } from './routes/libraries.ts';
import { trackerRoutes } from './routes/trackers.ts';
import { mangaRoutes } from './routes/manga.ts';
import { newsRoutes } from './routes/news.ts';
import { shelfRoutes } from './routes/shelf.ts';
import { panelRoutes } from './routes/panels.ts';
import { speechRoutes } from './routes/speech.ts';
import { audiobookRoutes } from './routes/audiobooks.ts';
import { syncRoutes } from './routes/sync.ts';
import { voiceRoutes } from './routes/voices.ts';

/** A request that may change something: everything but GET, HEAD and a preflight. */
function isWrite(c: Context<AppEnv>): boolean {
  const method = c.req.method;
  return method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS';
}

/** A read of an answer that's the same for everyone. */
function isPublicRead(c: Context<AppEnv>): boolean {
  const method = c.req.method;
  if (method !== 'GET' && method !== 'HEAD') return false;
  return isPublicPath(c.req.path);
}

export function makeApp(deps: Deps) {
  const allowed = deps.env.ALLOWED_ORIGINS;
  const app = new Hono<AppEnv>();

  const sharedRedis = isRedis(deps.redis) ? deps.redis : null;
  app.use('*', async (c, next) => {
    c.set('ip', clientIp(c, deps.env.CLIENT_IP_HEADER));
    c.set('redis', sharedRedis);
    // An answer is data for the app, never a page: opened by itself or framed, it does nothing.
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'");
    c.header('Referrer-Policy', 'no-referrer');
    const start = performance.now();
    await next();
    const ms = Math.round(performance.now() - start);
    const level = c.res.status >= 500 ? 'error' : c.req.path === '/health' ? 'trace' : 'debug';
    log[level]({ method: c.req.method, path: c.req.path, status: c.res.status, ms }, 'request');
  });
  const withCors = cors({
    origin: (origin) => (allowed.includes(origin) ? origin : null),
    credentials: true,
    allowMethods: ['GET', 'POST', 'DELETE'],
    allowHeaders: ['content-type', 'authorization'],
    // The server voice's sound says how long it is (routes/speech.ts).
    exposeHeaders: ['x-samples', 'x-rate'],
    maxAge: 600,
  });
  // Pages and covers (shared/src/public.ts) are read by any site, with no cookie, so what
  // Cloudflare keeps fits every reader. They skip cors(), which builds each answer again to add
  // its headers and Vary: Origin (docs/load-tests.md).
  app.use('*', async (c, next) => {
    if (isPublicRead(c)) {
      c.header('Access-Control-Allow-Origin', '*');
      await next();
      return;
    }
    // A preflight's answer is cors()'s own, so it's handed back.
    return withCors(c, next);
  });
  // A server whose sending is costly sends pages and covers on, and no pictures or sound itself (lib/media.ts).
  if (deps.env.JSON_ONLY) app.use('/v1/*', jsonOnly({ elsewhere: deps.env.MEDIA_ELSEWHERE, pool: deps.storagePool }));
  app.use('/v1/*', sameOriginWrites(allowed));
  // Reads that may come from a read copy go there, unless it's behind or hasn't this reader's last
  // write yet; each write leaves the cookie that says when it was made (db/reads.ts).
  const reads = deps.reads ?? onlyPrimary({ db: deps.db, pool: deps.pool });
  const primary = { db: deps.db, pool: deps.pool };
  app.use('/v1/*', async (c, next) => {
    if (isWrite(c)) c.set('read', primary);
    else c.set('read', await reads.pick(c));
    await next();
    if (isWrite(c) && c.res.status < 400) noteWrite(c, deps.env);
  });
  const usual = atMost(USUAL_BYTES, 'That request is too large.');
  app.use('/v1/*', (c, next) => {
    // Feedback comes with pictures, and says itself how much it takes (routes/feedback.ts).
    if (c.req.path === '/v1/feedback') return next();
    return usual(c, next);
  });

  app.route('/', healthRoutes(deps));
  app.route('/', adminRoutes(deps));
  // Accounts: Better Auth answers everything under /v1/auth (auth.ts).
  app.on(['GET', 'POST'], '/v1/auth/*', (c) => deps.auth.handler(c.req.raw));
  app.route('/v1', accountRoutes(deps));
  app.route('/v1', keysRoutes(deps));
  app.route('/v1', libraryRoutes(deps));
  app.route('/v1', syncRoutes(deps));
  app.route('/v1', fileRoutes(deps));
  app.route('/v1', shelfRoutes(deps));
  app.route('/v1', voiceRoutes(deps));
  app.route('/v1', aiRoutes(deps));
  app.route('/v1', feedbackRoutes(deps));
  app.route('/v1', newsRoutes(deps));
  app.route('/v1', speechRoutes(deps));
  app.route('/v1', audiobookRoutes());
  app.route('/v1', panelRoutes(deps));
  app.route('/v1', mangaRoutes(deps));
  app.route('/v1', trackerRoutes(deps));
  app.route('/v1', extensionRoutes(deps));

  app.notFound((c) => {
    neverKept(c);
    return c.json({ code: 'not_found', message: 'No such endpoint.' }, 404);
  });
  app.onError(onError);
  return app;
}
