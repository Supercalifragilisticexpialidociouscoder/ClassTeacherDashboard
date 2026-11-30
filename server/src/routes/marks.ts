import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { type Scope, actingRole } from '../authz/access.js';
import { dbNow, many, one, tx } from '../db/pool.js';
import { actorOf, parse } from '../http.js';
import { AppError, badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { applyPenalty } from '../lib/deadlines.js';
import { workStatus } from '../lib/status.js';
import { audit } from '../services/audit.js';
import { gradable, gradingRows, latePenalty, notReceivedText, revision, saveDraftMark } from '../services/grading.js';
import { isUuid, taskForRequest } from '../services/tasks.js';

const score = z.number().min(0).max(1000).refine((v) => Math.round(v * 100) === v * 100, 'At most two decimal places');

function finalizeRole(s: Scope): string {
  return actingRole(s, ['subject_teacher', 'class_teacher']);
}

export async function markRoutes(app: FastifyInstance) {
  const { pool } = app.deps;

  app.get('/tasks/:id/marks', async (req) => {
    const { id } = req.params as { id: string };
    const { task, perms } = await taskForRequest(req, pool, id);
    if (!perms.viewMarks) throw forbidden();
    const now = await dbNow(pool);
    const rows = await gradingRows(pool, task);
    return {
      task: { id: task.id, type: task.type, max_marks: task.max_marks, late_policy: task.late_policy, late_penalty_percent: task.late_penalty_percent, late_penalty_cap_percent: task.late_penalty_cap_percent },
      perms: { grade: perms.grade, review: perms.review, finalize: perms.finalize },
      rows: rows.map((r) => ({
        ...r,
        work_status: workStatus(r, now),
        gradable: gradable(task, r),
        suggested_penalty_percent: latePenalty(task, r),
      })),
    };
  });

  app.put('/tasks/:id/marks', async (req) => {
    const { id } = req.params as { id: string };
    const body = parse(z.object({
      entries: z.array(z.object({ enrollmentId: z.uuid(), rawScore: score.nullable(), feedback: z.string().max(2000).default('') })).min(1).max(500),
    }), req.body);
    return tx(pool, async (c) => {
      const { task, perms } = await taskForRequest(req, c, id, true);
      if (!perms.grade) throw forbidden('Only a teacher assigned to this subject can enter marks');
      if (task.status === 'draft' || task.status === 'cancelled') throw conflict('Marks can only be entered for published tasks');
      const actor = actorOf(req, 'subject_teacher');
      const rows = new Map((await gradingRows(c, task)).map((r) => [r.enrollment_id, r]));
      const errors: { enrollmentId: string; message: string }[] = [];
      for (const e of body.entries) {
        const r = rows.get(e.enrollmentId);
        if (!r) errors.push({ enrollmentId: e.enrollmentId, message: 'Student is not in this class' });
        else if (r.mark_status === 'finalized') errors.push({ enrollmentId: e.enrollmentId, message: `${r.roll_number}: finalized marks can only be changed through a correction` });
        else if (e.rawScore !== null && e.rawScore > Number(task.max_marks)) errors.push({ enrollmentId: e.enrollmentId, message: `${r.roll_number}: score exceeds the maximum of ${task.max_marks}` });
        else if (e.rawScore !== null && e.rawScore > 0 && !gradable(task, r)) {
          errors.push({ enrollmentId: e.enrollmentId, message: `${r.roll_number}: work has not been ${notReceivedText(task.type)}` });
        }
      }
      if (errors.length) throw new AppError(400, 'invalid_marks', errors[0].message, errors);

      let saved = 0;
      for (const e of body.entries) {
        if (await saveDraftMark(c, task, rows.get(e.enrollmentId)!, e.rawScore, e.feedback, actor)) saved++;
      }
      return { saved };
    });
  });

  app.post('/tasks/:id/marks/review', async (req) => {
    const { id } = req.params as { id: string };
    const body = parse(z.object({ enrollmentIds: z.array(z.uuid()).min(1).max(500) }), req.body);
    return tx(pool, async (c) => {
      const { task, perms, scope } = await taskForRequest(req, c, id, true);
      if (!perms.review) throw forbidden();
      const actor = actorOf(req, actingRole(scope, ['subject_teacher', 'class_teacher']));
      const marks = await many(c, `SELECT m.*, e.roll_number FROM marks m JOIN enrollments e ON e.id = m.enrollment_id
                                    WHERE m.task_id = $1 AND m.enrollment_id = ANY($2::uuid[]) FOR UPDATE OF m`, [id, body.enrollmentIds]);
      const bad = marks.filter((m) => m.status !== 'draft' || m.raw_score === null);
      if (marks.length !== body.enrollmentIds.length || bad.length) {
        throw badRequest(bad.length ? `${bad[0].roll_number}: only draft marks with a score can be marked reviewed` : 'Some students have no mark entered');
      }
      for (const m of marks) {
        await c.query(`UPDATE marks SET status = 'reviewed', reviewed_by = $2, reviewed_at = now(), updated_at = now(), version = version + 1 WHERE id = $1`, [m.id, actor.userId]);
        await revision(c, m.id, 'review', m, { ...m, status: 'reviewed' }, actor, null);
        await audit(c, actor, { action: 'marks.reviewed', entityType: 'mark', entityId: m.id, classId: task.class_id, taskId: id, summary: `${m.roll_number}: marked reviewed (${m.final_score}/${task.max_marks})` });
      }
      return { reviewed: marks.length };
    });
  });

  app.post('/tasks/:id/marks/finalize', async (req) => {
    const { id } = req.params as { id: string };
    const body = parse(z.object({ enrollmentIds: z.array(z.uuid()).min(1).max(500) }), req.body);
    return tx(pool, async (c) => {
      const { task, perms, scope } = await taskForRequest(req, c, id, true);
      if (!perms.finalize) throw forbidden('You are not authorised to finalize marks for this subject');
      const actor = actorOf(req, finalizeRole(scope));
      const marks = await many(c, `SELECT m.*, e.roll_number, e.student_id FROM marks m JOIN enrollments e ON e.id = m.enrollment_id
                                    WHERE m.task_id = $1 AND m.enrollment_id = ANY($2::uuid[]) FOR UPDATE OF m`, [id, body.enrollmentIds]);
      const bad = marks.filter((m) => m.status !== 'reviewed');
      if (marks.length !== body.enrollmentIds.length || bad.length) {
        throw badRequest(bad.length ? `${bad[0].roll_number}: marks must be reviewed before they can be finalized` : 'Some students have no mark entered');
      }
      for (const m of marks) {
        await c.query(`UPDATE marks SET status = 'finalized', finalized_by = $2, finalized_at = now(), updated_at = now(), version = version + 1 WHERE id = $1`, [m.id, actor.userId]);
        await revision(c, m.id, 'finalize', m, { ...m, status: 'finalized' }, actor, null);
        await audit(c, actor, {
          action: 'marks.finalized', entityType: 'mark', entityId: m.id, classId: task.class_id, taskId: id,
          summary: `${m.roll_number}: finalized ${m.final_score}/${task.max_marks}${m.is_proposed_zero ? ' (confirmed proposed zero for non-submission)' : ''}`,
        });
      }
      return { finalized: marks.length };
    });
  });

  app.post('/marks/:id/correct', async (req) => {
    const { id } = req.params as { id: string };
    const body = parse(z.object({ rawScore: score, feedback: z.string().max(2000).default(''), reason: z.string().trim().min(5, 'Explain the correction (at least 5 characters)').max(1000) }), req.body);
    if (!isUuid(id)) throw notFound('Mark');
    return tx(pool, async (c) => {
      const m = await one(c, `SELECT m.*, e.roll_number, e.student_id FROM marks m JOIN enrollments e ON e.id = m.enrollment_id WHERE m.id = $1 FOR UPDATE OF m`, [id]);
      if (!m) throw notFound('Mark');
      const { task, perms, scope } = await taskForRequest(req, c, m.task_id);
      if (!perms.finalize) throw forbidden('Only users authorised to finalize marks can correct them');
      if (m.status !== 'finalized') throw conflict('Only finalized marks use the correction workflow; edit drafts directly');
      if (body.rawScore > Number(task.max_marks)) throw badRequest(`Score exceeds the maximum of ${task.max_marks}`);
      const final = applyPenalty(body.rawScore, Number(m.penalty_percent));
      const actor = actorOf(req, finalizeRole(scope));
      await c.query(`SET LOCAL classflow.mark_correction = 'on'`);
      await c.query(`UPDATE marks SET raw_score = $2, final_score = $3, feedback = $4, is_proposed_zero = false, updated_at = now(), version = version + 1 WHERE id = $1`, [id, body.rawScore, final, body.feedback]);
      await c.query(`SET LOCAL classflow.mark_correction = 'off'`);
      await revision(c, id, 'correct', m, { status: 'finalized', raw_score: body.rawScore, final_score: final, feedback: body.feedback }, actor, body.reason);
      await audit(c, actor, {
        action: 'marks.corrected', entityType: 'mark', entityId: id, classId: task.class_id, taskId: task.id, reason: body.reason,
        summary: `${m.roll_number}: corrected finalized mark ${m.final_score} → ${final}`,
        before: { raw_score: m.raw_score, final_score: m.final_score, feedback: m.feedback }, after: { raw_score: body.rawScore, final_score: final, feedback: body.feedback },
      });
      return { finalScore: final };
    });
  });

  app.get('/marks/:id/history', async (req) => {
    const { id } = req.params as { id: string };
    if (!isUuid(id)) throw notFound('Mark');
    const m = await one(pool, 'SELECT task_id FROM marks WHERE id = $1', [id]);
    if (!m) throw notFound('Mark');
    const { perms } = await taskForRequest(req, pool, m.task_id);
    if (!perms.viewMarks) throw forbidden();
    return {
      revisions: await many(pool, `SELECT r.action, r.prev_status, r.new_status, r.prev_raw_score, r.new_raw_score, r.prev_final_score, r.new_final_score,
                                          r.prev_feedback, r.new_feedback, r.actor_role, r.reason, r.created_at, u.full_name AS actor_name
                                     FROM mark_revisions r LEFT JOIN users u ON u.id = r.actor_id WHERE r.mark_id = $1 ORDER BY r.created_at`, [id]),
    };
  });


}
