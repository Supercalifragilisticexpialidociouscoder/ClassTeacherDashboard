import { createHash, randomBytes } from 'node:crypto';
import { type Queryable, one } from '../db/pool.js';

export const SESSION_COOKIE = 'cf_session';

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export interface SessionUser {
  id: string;
  email: string;
  full_name: string;
  must_change_password: boolean;
}

export interface ActiveSession {
  sessionId: string;
  csrfToken: string;
  expiresAt: Date;
  user: SessionUser;
}

export async function createSession(q: Queryable, userId: string, ttlHours: number, ip: string | null, userAgent: string | null) {
  const token = randomBytes(32).toString('base64url');
  const csrfToken = randomBytes(24).toString('base64url');
  const row = await one<{ id: string; expires_at: Date }>(
    q,
    `INSERT INTO sessions (user_id, token_hash, csrf_token, expires_at, ip, user_agent)
     VALUES ($1, $2, $3, now() + make_interval(hours => $4), $5, $6) RETURNING id, expires_at`,
    [userId, sha256(token), csrfToken, ttlHours, ip, userAgent?.slice(0, 300) ?? null],
  );
  return { token, csrfToken, sessionId: row!.id, expiresAt: row!.expires_at };
}

/** Resolves a session token; extends the expiry (sliding window) at most once a minute. */
export async function resolveSession(q: Queryable, token: string, ttlHours: number): Promise<ActiveSession | null> {
  if (!token || token.length > 100) return null;
  const row = await one(
    q,
    `SELECT s.id, s.csrf_token, s.expires_at, s.last_seen_at,
            u.id AS user_id, u.email, u.full_name, u.must_change_password
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now() AND u.is_active`,
    [sha256(token)],
  );
  if (!row) return null;
  let expiresAt: Date = row.expires_at;
  if (Date.now() - new Date(row.last_seen_at).getTime() > 60_000) {
    const upd = await one<{ expires_at: Date }>(
      q,
      `UPDATE sessions SET last_seen_at = now(), expires_at = now() + make_interval(hours => $2)
        WHERE id = $1 RETURNING expires_at`,
      [row.id, ttlHours],
    );
    if (upd) expiresAt = upd.expires_at;
  }
  return {
    sessionId: row.id,
    csrfToken: row.csrf_token,
    expiresAt,
    user: { id: row.user_id, email: row.email, full_name: row.full_name, must_change_password: row.must_change_password },
  };
}

export async function revokeSession(q: Queryable, sessionId: string) {
  await q.query('UPDATE sessions SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL', [sessionId]);
}

export async function revokeAllSessions(q: Queryable, userId: string, exceptSessionId?: string) {
  await q.query(
    'UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL AND ($2::uuid IS NULL OR id <> $2)',
    [userId, exceptSessionId ?? null],
  );
}
