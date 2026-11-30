import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { dummyPasswordHash, hashPassword, passwordProblem, verifyPassword } from '../auth/password.js';
import { SESSION_COOKIE, createSession, revokeAllSessions, revokeSession } from '../auth/session.js';
import { loadGrants } from '../authz/grants.js';
import { many, one, tx } from '../db/pool.js';
import { actorOf, parse, requireAuth } from '../http.js';
import { AppError, badRequest } from '../lib/errors.js';
import { audit } from '../services/audit.js';
import { describeScopes } from '../services/scopes.js';

const loginBody = z.object({ email: z.string().trim().toLowerCase().email().max(254), password: z.string().min(1).max(200) });
const changeBody = z.object({ currentPassword: z.string().min(1).max(200), newPassword: z.string().min(1).max(200) });

export async function authRoutes(app: FastifyInstance) {
  const { pool, config } = app.deps;

  const cookieOptions = {
    path: '/',
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: config.cookieSecure,
  };

  app.post('/auth/login', {
    // Per IP + account; repeated failures also lock the account (LOGIN_MAX_ATTEMPTS).
    config: { rateLimit: { max: config.NODE_ENV === 'test' ? 1000 : 10, timeWindow: '1 minute', keyGenerator: (req) => `${req.ip}|${String((req.body as any)?.email ?? '').toLowerCase()}` } },
  }, async (req, reply) => {
    const body = parse(loginBody, req.body);
    const user = await one(pool, `SELECT id, password_hash, is_active, locked_until, failed_login_count FROM users WHERE email = $1`, [body.email]);
    const invalid = new AppError(401, 'invalid_credentials', 'Email or password is incorrect');
    if (!user) {
      await verifyPassword(await dummyPasswordHash(), body.password);
      throw invalid;
    }
    if (user.locked_until && new Date(user.locked_until) > new Date()) {
      throw new AppError(423, 'account_locked', 'Too many failed attempts. Try again later or contact the administrator.');
    }
    const ok = await verifyPassword(user.password_hash, body.password);
    if (!ok || !user.is_active) {
      const failures = user.failed_login_count + 1;
      const lock = failures >= config.LOGIN_MAX_ATTEMPTS;
      await pool.query(
        `UPDATE users SET failed_login_count = $2, locked_until = CASE WHEN $3 THEN now() + make_interval(mins => $4) ELSE locked_until END WHERE id = $1`,
        [user.id, lock ? 0 : failures, lock, config.LOGIN_LOCK_MINUTES],
      );
      await audit(pool, { userId: user.id, role: 'anonymous', requestId: req.id, ip: req.ip }, {
        action: lock ? 'auth.locked' : 'auth.login_failed', entityType: 'user', entityId: user.id,
        summary: lock ? 'Account locked after repeated failed sign-in attempts' : 'Failed sign-in attempt',
      });
      throw invalid;
    }
    const session = await tx(pool, async (c) => {
      await c.query('UPDATE users SET failed_login_count = 0, locked_until = NULL, last_login_at = now() WHERE id = $1', [user.id]);
      const s = await createSession(c, user.id, config.SESSION_TTL_HOURS, req.ip, req.headers['user-agent'] ?? null);
      await audit(c, { userId: user.id, role: 'user', requestId: req.id, ip: req.ip }, {
        action: 'auth.login', entityType: 'session', entityId: s.sessionId, summary: 'Signed in',
      });
      return s;
    });
    reply.setCookie(SESSION_COOKIE, session.token, { ...cookieOptions, expires: session.expiresAt });
    return { ok: true };
  });

  // ---------------------------------------------------------------- demo sign-in (DEMO_LOGIN only)
  if (config.DEMO_LOGIN) {
    app.get('/auth/demo-accounts', async () => ({
      accounts: await many(pool, `
        SELECT u.email, u.full_name, array_agg(r.role::text ORDER BY r.role) AS roles,
               (SELECT e.roll_number FROM enrollments e WHERE e.student_id = u.id AND e.status = 'active' LIMIT 1) AS roll_number
          FROM users u JOIN user_roles r ON r.user_id = u.id
         WHERE u.is_active GROUP BY u.id ORDER BY min(r.role) DESC, u.email LIMIT 1000`),
    }));

    app.post('/auth/demo-login', async (req, reply) => {
      const { email } = parse(z.object({ email: z.string().trim().toLowerCase().email().max(254) }), req.body);
      const user = await one(pool, 'SELECT id FROM users WHERE email = $1 AND is_active', [email]);
      if (!user) throw new AppError(404, 'not_found', 'No active account with that email');
      const session = await tx(pool, async (c) => {
        await c.query('UPDATE users SET last_login_at = now() WHERE id = $1', [user.id]);
        const s = await createSession(c, user.id, config.SESSION_TTL_HOURS, req.ip, req.headers['user-agent'] ?? null);
        await audit(c, { userId: user.id, role: 'user', requestId: req.id, ip: req.ip }, {
          action: 'auth.demo_login', entityType: 'session', entityId: s.sessionId, summary: 'Signed in with demo sign-in (DEMO_LOGIN enabled)',
        });
        return s;
      });
      reply.setCookie(SESSION_COOKIE, session.token, { ...cookieOptions, expires: session.expiresAt });
      return { ok: true };
    });
  }

  app.post('/auth/logout', async (req, reply) => {
    if (req.auth) {
      await revokeSession(pool, req.auth.sessionId);
      await audit(pool, actorOf(req, 'user'), { action: 'auth.logout', entityType: 'session', entityId: req.auth.sessionId, summary: 'Signed out' });
    }
    reply.clearCookie(SESSION_COOKIE, cookieOptions);
    return { ok: true };
  });

  app.get('/auth/me', async (req) => {
    const auth = requireAuth(req);
    return {
      user: auth.user,
      roles: auth.grants.roles,
      csrfToken: auth.csrfToken,
      sessionExpiresAt: auth.expiresAt,
      scopes: await describeScopes(pool, auth.grants),
    };
  });

  app.post('/auth/change-password', {
    config: { rateLimit: { max: config.NODE_ENV === 'test' ? 1000 : 10, timeWindow: '1 minute' } },
  }, async (req) => {
    const auth = requireAuth(req);
    const body = parse(changeBody, req.body);
    const problem = passwordProblem(body.newPassword);
    if (problem) throw badRequest(problem);
    if (body.newPassword === body.currentPassword) throw badRequest('The new password must differ from the current one');
    const row = await one(pool, 'SELECT password_hash FROM users WHERE id = $1', [auth.user.id]);
    if (!row || !(await verifyPassword(row.password_hash, body.currentPassword))) {
      throw new AppError(400, 'invalid_credentials', 'Current password is incorrect');
    }
    const hash = await hashPassword(body.newPassword);
    await tx(pool, async (c) => {
      await c.query('UPDATE users SET password_hash = $2, must_change_password = false, updated_at = now() WHERE id = $1', [auth.user.id, hash]);
      await revokeAllSessions(c, auth.user.id, auth.sessionId);
      await audit(c, actorOf(req, 'user'), { action: 'auth.password_changed', entityType: 'user', entityId: auth.user.id, summary: 'Changed own password; other sessions revoked' });
    });
    return { ok: true, grants: (await loadGrants(pool, auth.user.id)).roles };
  });
}
