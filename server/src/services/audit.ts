import type { Queryable } from '../db/pool.js';

export interface Actor {
  userId: string | null;
  role: string;
  requestId?: string;
  ip?: string | null;
}

export const SYSTEM_ACTOR: Actor = { userId: null, role: 'system' };

export interface AuditEvent {
  action: string;
  entityType: string;
  entityId?: string | null;
  classId?: string | null;
  taskId?: string | null;
  summary: string;
  before?: unknown;
  after?: unknown;
  reason?: string | null;
}

const SENSITIVE = /password|token|secret|hash/i;

function scrub(v: unknown): unknown {
  if (v === undefined || v === null) return null;
  if (Array.isArray(v)) return v.map(scrub);
  if (typeof v === 'object' && !(v instanceof Date)) {
    return Object.fromEntries(Object.entries(v as object).filter(([k]) => !SENSITIVE.test(k)).map(([k, x]) => [k, scrub(x)]));
  }
  return v;
}

/** Appends an immutable audit event. Must run in the same transaction as the change it records. */
export async function audit(q: Queryable, actor: Actor, e: AuditEvent): Promise<void> {
  await q.query(
    `INSERT INTO audit_events (actor_id, actor_role, action, entity_type, entity_id, class_id, task_id, summary, before, after, reason, request_id, ip)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
    [
      actor.userId, actor.role, e.action, e.entityType, e.entityId ?? null, e.classId ?? null, e.taskId ?? null,
      e.summary, e.before === undefined ? null : JSON.stringify(scrub(e.before)), e.after === undefined ? null : JSON.stringify(scrub(e.after)),
      e.reason ?? null, actor.requestId ?? null, actor.ip ?? null,
    ],
  );
}
