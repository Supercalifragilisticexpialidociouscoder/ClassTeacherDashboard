import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { TaskPermissions } from '../authz/access.js';
import { dbNow, many, one, tx } from '../db/pool.js';
import { actorOf, parse } from '../http.js';
import { AppError, badRequest, forbidden } from '../lib/errors.js';
import { evaluateTiming } from '../lib/deadlines.js';
import { isPhysical, physicalStatus } from '../lib/status.js';
import { audit } from '../services/audit.js';
import { notify, teacherUserIdsFor } from '../services/notifications.js';
import { ensureCollectionEntries, taskForRequest } from '../services/tasks.js';

type CStatus = 'not_collected' | 'collected' | 'verified' | 'correction_required';
type Action = 'confirm' | 'verify' | 'return' | 'undo_collection' | 'undo_check';

/**
 * Physical collection state machine. Only a CR can confirm that work was physically received;
 * reversing any recorded step is a correction that needs a reason and is preserved in history.
 */
const TRANSITIONS: Record<Action, { from: CStatus[]; to: CStatus; reasonRequired: boolean; allowed: (p: TaskPermissions) => boolean }> = {
  confirm: { from: ['not_collected', 'correction_required'], to: 'collected', reasonRequired: false, allowed: (p) => p.collect },
  verify: { from: ['collected'], to: 'verified', reasonRequired: false, allowed: (p) => p.collect },
  return: { from: ['collected', 'verified'], to: 'correction_required', reasonRequired: true, allowed: (p) => p.collect || p.manage },
  undo_collection: { from: ['collected', 'verified', 'correction_required'], to: 'not_collected', reasonRequired: true, allowed: (p) => p.correctCollection },
  undo_check: { from: ['verified', 'correction_required'], to: 'collected', reasonRequired: true, allowed: (p) => p.correctCollection },
};

const LABEL: Record<CStatus, string> = { not_collected: 'not collected', collected: 'collected', verified: 'checked', correction_required: 'needs correction' };

export async function collectionRoutes(app: FastifyInstance) {
  const { pool } = app.deps;

  app.get('/tasks/:id/collection', async (req) => {
    const { id } = req.params as { id: string };
    const { task, perms } = await taskForRequest(req, pool, id);
    if (!isPhysical(task.type)) throw badRequest('Only assignments and records are collected physically');
    if (!perms.viewRoster) throw forbidden();
    if (task.published_at) await ensureCollectionEntries(pool, task);
    const now = await dbNow(pool);
    const rows = await many(pool, `
      SELECT ce.id, ce.enrollment_id, e.roll_number, u.full_name AS student_name, e.status AS enrollment_status,
             ce.status, ce.collected_at, cu.full_name AS collected_by_name, ce.is_late, ce.late_seconds,
             ce.checked_at, ku.full_name AS checked_by_name, ce.check_note, ce.correction_reason, ce.updated_at,
             m.status AS mark_status, m.final_score
        FROM collection_entries ce
        JOIN enrollments e ON e.id = ce.enrollment_id
        JOIN users u ON u.id = e.student_id
        LEFT JOIN users cu ON cu.id = ce.collected_by
        LEFT JOIN users ku ON ku.id = ce.checked_by
        LEFT JOIN marks m ON m.task_id = ce.task_id AND m.enrollment_id = ce.enrollment_id
       WHERE ce.task_id = $1 AND (e.status = 'active' OR ce.status <> 'not_collected')
       ORDER BY length(e.roll_number), e.roll_number`, [id]);
    return {
      now,
      task: { id: task.id, type: task.type, status: task.status, effective_deadline: task.effective_deadline, final_cutoff: task.final_cutoff },
      perms: { collect: perms.collect, correct: perms.correctCollection, teacherReturn: perms.manage },
      entries: rows.map((r) => ({
        ...r,
        display_status: physicalStatus(task, r.status, now),
        mark_status: perms.viewMarks ? r.mark_status : undefined,
        final_score: perms.viewMarks ? r.final_score : undefined,
      })),
    };
  });

  app.post('/tasks/:id/collection/actions', {
    config: { rateLimit: { max: 120, timeWindow: '1 minute' } },
  }, async (req) => {
    const { id } = req.params as { id: string };
    const body = parse(z.object({
      action: z.enum(['confirm', 'verify', 'return', 'undo_collection', 'undo_check']),
      enrollmentIds: z.array(z.uuid()).min(1).max(500),
      reason: z.string().trim().max(1000).optional(),
      note: z.string().trim().max(500).optional(),
    }), req.body);
    const rule = TRANSITIONS[body.action];
    if (rule.reasonRequired && (!body.reason || body.reason.length < 3)) throw badRequest('A reason is required for this action');

    return tx(pool, async (c) => {
      const { task, perms } = await taskForRequest(req, c, id, true);
      if (!isPhysical(task.type)) throw badRequest('Only assignments and records are collected physically');
      if (!rule.allowed(perms)) {
        throw forbidden(body.action === 'confirm' || body.action === 'verify'
          ? 'Only a class representative assigned to this class and subject can record physical collection'
          : undefined);
      }
      const role = body.action === 'confirm' || body.action === 'verify' ? 'cr' : perms.manage ? 'subject_teacher' : 'cr';
      const actor = actorOf(req, role);
      const now = await dbNow(c);
      const timing = evaluateTiming(task, now);
      const updated: string[] = [];
      const skipped: { enrollmentId: string; reason: string }[] = [];

      const entries = await many(c, `
        SELECT ce.*, e.roll_number, e.student_id, cu.full_name AS collected_by_name
          FROM collection_entries ce JOIN enrollments e ON e.id = ce.enrollment_id LEFT JOIN users cu ON cu.id = ce.collected_by
         WHERE ce.task_id = $1 AND ce.enrollment_id = ANY($2::uuid[])
         ORDER BY ce.id FOR UPDATE OF ce`, [id, body.enrollmentIds]);
      const found = new Set(entries.map((e) => e.enrollment_id));
      for (const eid of body.enrollmentIds) if (!found.has(eid)) skipped.push({ enrollmentId: eid, reason: 'Student is not on this task roster' });

      for (const e of entries) {
        if (!rule.from.includes(e.status)) {
          skipped.push({
            enrollmentId: e.enrollment_id,
            reason: e.status === 'collected' && body.action === 'confirm'
              ? `Already collected by ${e.collected_by_name ?? 'someone'} at ${new Date(e.collected_at).toISOString()}`
              : `Cannot ${body.action.replace('_', ' ')} when status is "${LABEL[e.status as CStatus]}"`,
          });
          continue;
        }
        if (body.action === 'confirm' && e.status === 'not_collected' && !timing.accepted) {
          skipped.push({ enrollmentId: e.enrollment_id, reason: 'The final cutoff has passed; new collections are closed' });
          continue;
        }
        const sets: string[] = ['status = $2', 'updated_at = now()', 'version = version + 1'];
        const params: unknown[] = [e.id, rule.to];
        const p = (v: unknown) => { params.push(v); return `$${params.length}`; };
        switch (body.action) {
          case 'confirm':
            sets.push(`collected_at = ${p(now)}`, `collected_by = ${p(req.auth!.user.id)}`, 'checked_at = NULL', 'checked_by = NULL', 'correction_reason = NULL');
            // Lateness is decided by the first collection; re-collection after a requested correction keeps it.
            if (e.status === 'not_collected') sets.push(`is_late = ${p(timing.late)}`, `late_seconds = ${p(timing.lateSeconds)}`);
            break;
          case 'verify':
            sets.push(`checked_at = ${p(now)}`, `checked_by = ${p(req.auth!.user.id)}`, `check_note = ${p(body.note ?? '')}`);
            break;
          case 'return':
            sets.push(`correction_reason = ${p(body.reason)}`, `checked_at = ${p(now)}`, `checked_by = ${p(req.auth!.user.id)}`);
            break;
          case 'undo_collection':
            sets.push('collected_at = NULL', 'collected_by = NULL', 'checked_at = NULL', 'checked_by = NULL', 'is_late = false', 'late_seconds = 0', 'correction_reason = NULL');
            break;
          case 'undo_check':
            sets.push('checked_at = NULL', 'checked_by = NULL', 'correction_reason = NULL');
            break;
        }
        await c.query(`UPDATE collection_entries SET ${sets.join(', ')} WHERE id = $1`, params);
        await c.query(
          'INSERT INTO collection_events (entry_id, from_status, to_status, actor_id, actor_role, reason) VALUES ($1,$2,$3,$4,$5,$6)',
          [e.id, e.status, rule.to, req.auth!.user.id, role, body.reason ?? body.note ?? null],
        );
        await audit(c, actor, {
          action: `collection.${body.action}`, entityType: 'collection_entry', entityId: e.id, classId: task.class_id, taskId: id,
          summary: `${e.roll_number}: ${LABEL[e.status as CStatus]} → ${LABEL[rule.to]}${body.action === 'confirm' && timing.late && e.status === 'not_collected' ? ' (late)' : ''}`,
          before: { status: e.status, collected_at: e.collected_at, collected_by: e.collected_by },
          after: { status: rule.to, at: now }, reason: body.reason ?? null,
        });
        const what = task.type === 'assignment' ? 'assignment' : 'record';
        if (body.action === 'confirm') {
          await notify(c, [e.student_id], { type: 'collected', taskId: id, link: `/tasks/${id}`, dedupeKey: `collected:${e.id}:${now.toISOString()}`, title: `Your ${what} was collected: ${task.title}`, body: `Recorded by ${req.auth!.user.full_name}${timing.late && e.status === 'not_collected' ? ' after the deadline' : ''}.` });
        } else if (body.action === 'return') {
          await notify(c, [e.student_id], { type: 'submission_returned', taskId: id, link: `/tasks/${id}`, dedupeKey: `col-return:${e.id}:${now.toISOString()}`, title: `Correction needed: ${task.title}`, body: body.reason });
        } else if (body.action === 'verify') {
          await notify(c, [e.student_id], { type: 'submission_accepted', taskId: id, link: `/tasks/${id}`, dedupeKey: `col-verify:${e.id}:${now.toISOString()}`, title: `Checked and sent for teacher review: ${task.title}` });
        }
        updated.push(e.enrollment_id);
      }

      if (body.action === 'confirm' && updated.length) {
        const totals = await one(c, `SELECT count(*) FILTER (WHERE status <> 'not_collected')::int AS done, count(*)::int AS total FROM collection_entries WHERE task_id = $1`, [id]);
        await notify(c, await teacherUserIdsFor(c, task.class_subject_id), {
          type: 'collection_summary', taskId: id, link: `/tasks/${id}`, dedupeKey: `collection-summary:${id}:${now.toISOString()}`,
          title: `${updated.length} ${task.type === 'assignment' ? 'assignment(s)' : 'record(s)'} collected: ${task.title}`,
          body: `${totals.done} of ${totals.total} collected so far. Recorded by ${req.auth!.user.full_name}.`,
        });
      }
      if (!updated.length && skipped.length) throw new AppError(409, 'nothing_updated', skipped[0].reason, { skipped });
      return { updated: updated.length, skipped };
    });
  });

  app.get('/tasks/:id/collection/:enrollmentId/history', async (req) => {
    const { id, enrollmentId } = req.params as { id: string; enrollmentId: string };
    const { perms } = await taskForRequest(req, pool, id);
    if (!perms.viewRoster) throw forbidden();
    return {
      events: await many(pool, `SELECT ev.from_status, ev.to_status, ev.actor_role, ev.reason, ev.created_at, u.full_name AS actor_name
                                  FROM collection_events ev JOIN collection_entries ce ON ce.id = ev.entry_id JOIN users u ON u.id = ev.actor_id
                                 WHERE ce.task_id = $1 AND ce.enrollment_id = $2 ORDER BY ev.created_at`, [id, enrollmentId]),
    };
  });
}
