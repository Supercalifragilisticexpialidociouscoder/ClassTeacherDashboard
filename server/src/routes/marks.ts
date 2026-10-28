import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { type Scope, actingRole } from '../authz/access.js';
import { type Client, type Queryable, dbNow, many, one, tx } from '../db/pool.js';
import { actorOf, parse, requireAuth } from '../http.js';
import { AppError, badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { applyPenalty, penaltyForLateSeconds } from '../lib/deadlines.js';
import { physicalStatus, pptStatus } from '../lib/status.js';
import { audit } from '../services/audit.js';
import { notify } from '../services/notifications.js';
import { studentWork } from '../services/studentWork.js';
import { type TaskRow, isUuid, taskForRequest } from '../services/tasks.js';

const score = z.number().min(0).max(1000).refine((v) => Math.round(v * 100) === v * 100, 'At most two decimal places');

/** Roster with each student's work state, lateness and mark, for the grading table. */
async function gradingRows(q: Queryable, task: TaskRow) {
  return many(q, `
    SELECT e.id AS enrollment_id, e.roll_number, u.full_name AS student_name, u.id AS student_id, e.status AS enrollment_status,
           g.label AS group_label, sb.status AS submission_status, sb.late_seconds AS submission_late_seconds, sb.accepted_at,
           ce.status AS collection_status, ce.late_seconds AS collection_late_seconds,
           m.id AS mark_id, m.status AS mark_status, m.raw_score, m.penalty_percent, m.final_score, m.feedback, m.is_proposed_zero,
           m.entered_at, eu.full_name AS entered_by_name, m.reviewed_at, ru.full_name AS reviewed_by_name,
           m.finalized_at, fu.full_name AS finalized_by_name, m.version AS mark_version
      FROM enrollments e
      JOIN users u ON u.id = e.student_id
      LEFT JOIN group_members gm ON gm.task_id = $1 AND gm.enrollment_id = e.id AND gm.left_at IS NULL
      LEFT JOIN ppt_groups g ON g.id = gm.group_id
      LEFT JOIN submissions sb ON sb.group_id = g.id
      LEFT JOIN collection_entries ce ON ce.task_id = $1 AND ce.enrollment_id = e.id
      LEFT JOIN marks m ON m.task_id = $1 AND m.enrollment_id = e.id
      LEFT JOIN users eu ON eu.id = m.entered_by
      LEFT JOIN users ru ON ru.id = m.reviewed_by
      LEFT JOIN users fu ON fu.id = m.finalized_by
     WHERE e.class_id = $2 AND (e.status = 'active' OR m.id IS NOT NULL)
     ORDER BY length(e.roll_number), e.roll_number`, [task.id, task.class_id]);
}

/**
 * Non-zero marks require received work: a PPT upload, a collected assignment, or a record the CR
 * has checked. This keeps missing records out of the teacher's accepted-review queue.
 */
function gradable(task: TaskRow, r: any): boolean {
  if (task.type === 'ppt') return ['submitted', 'submitted_late', 'returned'].includes(r.submission_status);
  if (task.type === 'assignment') return ['collected', 'verified'].includes(r.collection_status);
  return r.collection_status === 'verified';
}

function latePenalty(task: TaskRow, r: any): number {
  const late = task.type === 'ppt' ? r.submission_late_seconds : r.collection_late_seconds;
  return penaltyForLateSeconds(task, Number(late ?? 0));
}

function finalizeRole(s: Scope): string {
  return actingRole(s, ['subject_teacher', 'class_teacher', 'cr']);
}

async function revision(c: Client, markId: string, action: string, prev: any, next: any, actor: { userId: string | null; role: string }, reason: string | null) {
  await c.query(
    `INSERT INTO mark_revisions (mark_id, action, prev_status, new_status, prev_raw_score, new_raw_score, prev_final_score, new_final_score,
                                 prev_feedback, new_feedback, actor_id, actor_role, reason)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [markId, action, prev?.status ?? null, next.status, prev?.raw_score ?? null, next.raw_score ?? null, prev?.final_score ?? null,
     next.final_score ?? null, prev?.feedback ?? null, next.feedback ?? null, actor.userId, actor.role, reason],
  );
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
        work_status: task.type === 'ppt' ? pptStatus(task, r.submission_status, now) : physicalStatus(task, r.collection_status, now),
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
          errors.push({ enrollmentId: e.enrollmentId, message: `${r.roll_number}: work has not been ${task.type === 'ppt' ? 'submitted' : task.type === 'record' ? 'collected and checked by the CR' : 'collected'}` });
        }
      }
      if (errors.length) throw new AppError(400, 'invalid_marks', errors[0].message, errors);

      let saved = 0;
      for (const e of body.entries) {
        const r = rows.get(e.enrollmentId)!;
        const prev = r.mark_id ? await one(c, 'SELECT * FROM marks WHERE id = $1 FOR UPDATE', [r.mark_id]) : null;
        if (prev?.status === 'finalized') throw conflict('A mark was finalized concurrently; reload and try again');
        const penalty = e.rawScore === null ? 0 : latePenalty(task, r);
        const final = e.rawScore === null ? null : applyPenalty(e.rawScore, penalty);
        // Re-saving an unchanged row must not reset its review state.
        if (prev && (prev.raw_score === null ? e.rawScore === null : Number(prev.raw_score) === e.rawScore) && prev.feedback === e.feedback) continue;
        const next = { status: 'draft', raw_score: e.rawScore, final_score: final, feedback: e.feedback };
        const m = await one(c, `
          INSERT INTO marks (task_id, enrollment_id, status, raw_score, penalty_percent, final_score, feedback, entered_by, entered_at, is_proposed_zero)
          VALUES ($1, $2, 'draft', $3, $4, $5, $6, $7, now(), false)
          ON CONFLICT (task_id, enrollment_id) DO UPDATE SET status = 'draft', raw_score = EXCLUDED.raw_score, penalty_percent = EXCLUDED.penalty_percent,
            final_score = EXCLUDED.final_score, feedback = EXCLUDED.feedback, entered_by = EXCLUDED.entered_by, entered_at = now(),
            reviewed_by = NULL, reviewed_at = NULL, is_proposed_zero = false, updated_at = now(), version = marks.version + 1
          RETURNING id`, [id, e.enrollmentId, e.rawScore, penalty, final, e.feedback, actor.userId]);
        await revision(c, m.id, prev ? 'update' : 'enter', prev, next, actor, null);
        await audit(c, actor, {
          action: prev ? 'marks.updated' : 'marks.entered', entityType: 'mark', entityId: m.id, classId: task.class_id, taskId: id,
          summary: `${r.roll_number}: ${e.rawScore === null ? 'cleared' : `${e.rawScore}/${task.max_marks}${penalty ? ` − ${penalty}% late penalty = ${final}` : ''}`} (draft)`,
          before: prev ? { status: prev.status, raw_score: prev.raw_score, final_score: prev.final_score } : undefined,
          after: { status: 'draft', raw_score: e.rawScore, final_score: final, penalty_percent: penalty },
        });
        saved++;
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
        await notify(c, [m.student_id], {
          type: 'marks_published', taskId: id, link: `/tasks/${id}`, dedupeKey: `marks:${m.id}:final`,
          title: `Marks published: ${task.title}`, body: `${m.final_score} / ${task.max_marks}`,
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
      await notify(c, [m.student_id], {
        type: 'marks_published', taskId: task.id, link: `/tasks/${task.id}`, dedupeKey: `marks:${id}:rev${m.version + 1}`,
        title: `Marks revised: ${task.title}`, body: `${m.final_score} → ${final} / ${task.max_marks}. Reason: ${body.reason}`,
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

  /** A student's finalized marks across every subject. */
  app.get('/me/marks', async (req) => {
    const auth = requireAuth(req);
    const ids = auth.grants.enrollments.map((e) => e.enrollmentId);
    const now = await dbNow(pool);
    const work = (await studentWork(pool, ids, now)).filter((w) => w.mark);
    if (!work.length) return { marks: [] };
    const tasks = await many(pool, `SELECT t.id, t.title, t.type, t.max_marks, s.code AS subject_code, s.name AS subject_name
                                      FROM tasks t JOIN class_subjects cs ON cs.id = t.class_subject_id JOIN subjects s ON s.id = cs.subject_id
                                     WHERE t.id = ANY($1)`, [work.map((w) => w.taskId)]);
    const byId = new Map(tasks.map((t) => [t.id, t]));
    return { marks: work.map((w) => ({ ...w, task: byId.get(w.taskId) })).sort((a, b) => +new Date(b.mark!.finalizedAt) - +new Date(a.mark!.finalizedAt)) };
  });

}
