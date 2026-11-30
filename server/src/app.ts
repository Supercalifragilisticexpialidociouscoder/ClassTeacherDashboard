import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import { SESSION_COOKIE, resolveSession } from './auth/session.js';
import { loadGrants } from './authz/grants.js';
import type { Config } from './config.js';
import type { Pool } from './db/pool.js';
import { AppError, forbidden } from './lib/errors.js';
import { adminRoutes } from './routes/admin.js';
import { allocationRoutes } from './routes/allocation.js';
import { authRoutes } from './routes/auth.js';
import { classRoutes } from './routes/classes.js';
import { collectionRoutes } from './routes/collection.js';
import { fileRoutes } from './routes/files.js';
import { labRoutes } from './routes/lab.js';
import { markRoutes } from './routes/marks.js';
import { meRoutes } from './routes/me.js';
import { metaRoutes } from './routes/meta.js';
import { notificationRoutes } from './routes/notifications.js';
import { reportRoutes } from './routes/reports.js';
import { submissionRoutes } from './routes/submissions.js';
import { taskRoutes } from './routes/tasks.js';
import type { StorageDriver } from './storage/index.js';

export interface Deps {
  config: Config;
  pool: Pool;
  storage: StorageDriver;
}

declare module 'fastify' {
  interface FastifyInstance {
    deps: Deps;
  }
}

// Routes reachable while a user still has to replace a temporary password.
const PASSWORD_CHANGE_ALLOWED = new Set(['/api/auth/me', '/api/auth/change-password', '/api/auth/logout', '/api/config']);

export async function buildApp(deps: Deps): Promise<FastifyInstance> {
  const { config } = deps;
  const app = Fastify({
    logger: config.NODE_ENV === 'test' ? false : { level: config.LOG_LEVEL, redact: ['req.headers.cookie', 'req.headers["x-csrf-token"]'] },
    trustProxy: config.TRUST_PROXY,
    genReqId: () => randomUUID(),
    bodyLimit: 1024 * 1024,
  });
  app.decorate('deps', deps);
  app.decorateRequest('auth', null);

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
        fontSrc: ["'self'"],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        // Only meaningful behind HTTPS; on a plain-HTTP campus deployment it would break asset loading.
        upgradeInsecureRequests: config.cookieSecure ? [] : null,
      },
    },
    hsts: config.cookieSecure ? { maxAge: 31_536_000, includeSubDomains: true } : false,
  });
  await app.register(cookie);
  // Limits are keyed per signed-in user (campus networks put many students behind one NAT address)
  // and run after the session is resolved; anonymous requests fall back to the client IP.
  await app.register(rateLimit, { global: false, hook: 'preHandler', keyGenerator: (req) => req.auth?.user.id ?? req.ip });
  await app.register(multipart, { limits: { fileSize: 500 * 1024 * 1024, files: 1 } });

  app.setErrorHandler((err: any, req, reply) => {
    if (err instanceof AppError) {
      return reply.status(err.status).send({ error: { code: err.code, message: err.message, details: err.details } });
    }
    if (err instanceof ZodError) {
      return reply.status(400).send({
        error: { code: 'validation_error', message: 'Some fields are invalid', details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) },
      });
    }
    if (err.code === '23505') return reply.status(409).send({ error: { code: 'conflict', message: 'A record with these details already exists' } });
    if (['23514', '23503', '22P02', '22007', '22008', '23502'].includes(err.code)) {
      req.log.warn({ err }, 'constraint violation');
      return reply.status(400).send({ error: { code: 'constraint_violation', message: 'The request violates a data integrity rule' } });
    }
    if (typeof err.statusCode === 'number' && err.statusCode < 500) {
      return reply.status(err.statusCode).send({ error: { code: err.statusCode === 429 ? 'rate_limited' : 'bad_request', message: err.message } });
    }
    req.log.error({ err }, 'unhandled error');
    return reply.status(500).send({ error: { code: 'internal_error', message: 'An unexpected error occurred', requestId: req.id } });
  });

  app.addHook('onRequest', async (req) => {
    if (!req.url.startsWith('/api/')) return;
    const token = req.cookies[SESSION_COOKIE];
    if (!token) return;
    const session = await resolveSession(deps.pool, token, config.SESSION_TTL_HOURS);
    if (session) req.auth = { ...session, grants: await loadGrants(deps.pool, session.user.id) };
  });

  app.addHook('preHandler', async (req) => {
    if (!req.url.startsWith('/api/')) return;
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      const origin = req.headers.origin;
      if (origin) {
        let originHost = '';
        try { originHost = new URL(origin).host; } catch { /* invalid origin */ }
        if (originHost !== req.host) throw forbidden('Cross-origin request rejected');
      }
      // Custom-header CSRF token: cross-site forms cannot set it and cross-origin fetches are not allowed by CORS.
      if (req.auth && req.headers['x-csrf-token'] !== req.auth.csrfToken) {
        throw new AppError(403, 'csrf_failed', 'Your session token is missing or stale. Reload the page and try again.');
      }
    }
    if (req.auth?.user.must_change_password && !PASSWORD_CHANGE_ALLOWED.has(req.routeOptions.url ?? '')) {
      throw new AppError(403, 'password_change_required', 'You must change your temporary password before continuing');
    }
  });

  app.addHook('onSend', async (req, reply) => {
    if (req.url.startsWith('/api/') && !reply.hasHeader('cache-control')) reply.header('cache-control', 'no-store');
  });

  await app.register(async (api) => {
    await api.register(metaRoutes);
    await api.register(authRoutes);
    await api.register(adminRoutes);
    await api.register(classRoutes);
    await api.register(taskRoutes);
    await api.register(allocationRoutes);
    await api.register(submissionRoutes);
    await api.register(collectionRoutes);
    await api.register(markRoutes);
    await api.register(labRoutes);
    await api.register(fileRoutes);
    await api.register(notificationRoutes);
    await api.register(meRoutes);
    await api.register(reportRoutes);
  }, { prefix: '/api' });

  const webDir = config.WEB_DIST_DIR ? path.resolve(config.WEB_DIST_DIR) : null;
  if (webDir && fs.existsSync(path.join(webDir, 'index.html'))) {
    await app.register(fastifyStatic, { root: webDir, wildcard: false, index: false });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/') || (req.method !== 'GET' && req.method !== 'HEAD')) {
        return reply.status(404).send({ error: { code: 'not_found', message: 'Route not found' } });
      }
      return reply.header('cache-control', 'no-cache').sendFile('index.html');
    });
  } else {
    app.setNotFoundHandler((_req, reply) => reply.status(404).send({ error: { code: 'not_found', message: 'Route not found' } }));
  }

  return app;
}
