import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { many, one } from '../db/pool.js';
import { parse, requireAuth } from '../http.js';
import { notFound } from '../lib/errors.js';
import { isUuid } from '../services/tasks.js';

export async function notificationRoutes(app: FastifyInstance) {
  const { pool } = app.deps;

  app.get('/notifications', async (req) => {
    const auth = requireAuth(req);
    const qy = parse(z.object({ unread: z.enum(['true', 'false']).optional(), limit: z.coerce.number().int().min(1).max(100).default(30), before: z.iso.datetime({ offset: true }).optional() }), req.query);
    const rows = await many(pool, `
      SELECT id, type, title, body, link, task_id, created_at, read_at FROM notifications
       WHERE user_id = $1 AND ($2::boolean IS NULL OR (read_at IS NULL) = $2) AND ($3::timestamptz IS NULL OR created_at < $3)
       ORDER BY created_at DESC LIMIT $4`,
      [auth.user.id, qy.unread === undefined ? null : qy.unread === 'true', qy.before ?? null, qy.limit]);
    const unread = await one(pool, 'SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND read_at IS NULL', [auth.user.id]);
    return { notifications: rows, unread: unread.n };
  });

  app.get('/notifications/unread-count', async (req) => {
    const auth = requireAuth(req);
    const r = await one(pool, 'SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND read_at IS NULL', [auth.user.id]);
    return { unread: r.n };
  });

  app.post('/notifications/:id/read', async (req) => {
    const auth = requireAuth(req);
    const { id } = req.params as { id: string };
    if (!isUuid(id)) throw notFound('Notification');
    const r = await pool.query('UPDATE notifications SET read_at = coalesce(read_at, now()) WHERE id = $1 AND user_id = $2', [id, auth.user.id]);
    if (!r.rowCount) throw notFound('Notification');
    return { ok: true };
  });

  app.post('/notifications/read-all', async (req) => {
    const auth = requireAuth(req);
    const r = await pool.query('UPDATE notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL', [auth.user.id]);
    return { updated: r.rowCount };
  });
}
