import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { type Client, dbNow, many, one, tx } from '../db/pool.js';
import { actorOf, parse, requireAuth } from '../http.js';
import { AppError, badRequest, conflict, deadlinePassed, forbidden, notFound } from '../lib/errors.js';
import { evaluateTiming } from '../lib/deadlines.js';
import { workStatus } from '../lib/status.js';
import { audit } from '../services/audit.js';
import { gradingRows, saveDraftMark } from '../services/grading.js';
import {
  type LabWorkRow, MAX_SHOTS_PER_STEP, labEditBlock, labWorkView, listLabSteps, lockLabWork, replaceLabSteps, startLabWork,
} from '../services/lab.js';
import { notify } from '../services/notifications.js';
import { getSettings } from '../services/settings.js';
import { type TaskRow, assertManage, isUuid, loadTask, roleForManage, taskForRequest } from '../services/tasks.js';
import { handleUpload, insertFileRow } from '../services/uploads.js';

/** Screenshots are compressed in the browser to a few hundred KB; this only stops abuse. */
const MAX_EVIDENCE_MB = 8;
const score = z.number().min(0).max(1000).refine((v) => Math.round(v * 100) === v * 100, 'At most two decimal places');

const stepsBody = z.object({
  steps: z.array(z.object({
    id: z.uuid().optional(),
    title: z.string().trim().min(1, 'Every step needs a title').max(300),
    instructions: z.string().max(5000).default(''),
    expectedOutput: z.string().max(5000).default(''),
  })).max(60),
});

const reviewBody = z.object({
  decision: z.enum(['approved', 'returned']),
  verifiedStepIds: z.array(z.uuid()).max(60).default([]),
  remarks: z.string().trim().max(2000).default(''),
  rawScore: score.nullable().default(null),
});

/** The lab practical a student is working on, with their enrollment. 404 for everyone else. */
async function studentLab(req: FastifyRequest, q: Client | any, taskId: string, lock = false) {
  const access = await taskForRequest(req, q, taskId, lock);
  if (access.task.type !== 'lab') throw notFound('Practical');
  const enrollmentId = access.perms.studentEnrollmentId;
  if (!enrollmentId) throw forbidden('Only students in this class work on the practical');
  return { ...access, enrollmentId };
}

function assertEditable(task: TaskRow, work: LabWorkRow | null, now: Date) {
  const block = labEditBlock(task, work, now);
  if (block) throw block.includes('cutoff') ? deadlinePassed(block) : conflict(block);
}

async function activeStep(q: any, taskId: string, stepId: string) {
  if (!isUuid(stepId)) throw notFound('Step');
  const step = await one(q, 'SELECT id, title, sort_order FROM lab_steps WHERE id = $1 AND task_id = $2 AND is_active', [stepId, taskId]);
  if (!step) throw notFound('Step');
  return step;
}

/** A changed step must be checked again by the teacher. */
async function touchStep(c: Client, work: LabWorkRow, stepId: string, patch: { done?: boolean }) {
  await c.query(
    `INSERT INTO lab_step_entries (lab_work_id, task_id, step_id, done, done_at) VALUES ($1, $2, $3, coalesce($4, false), CASE WHEN $4 THEN now() END)
     ON CONFLICT (lab_work_id, step_id) DO UPDATE SET
       done = coalesce($4, lab_step_entries.done),
       done_at = CASE WHEN $4 IS NULL THEN lab_step_entries.done_at WHEN $4 THEN now() ELSE NULL END,
       verified = false, verified_by = NULL, verified_at = NULL`,
    [work.id, work.task_id, stepId, patch.done ?? null]);
  await c.query('UPDATE lab_work SET updated_at = now() WHERE id = $1', [work.id]);
}

async function loadWorkForStaff(req: FastifyRequest, q: any, workId: string, lock = false) {
  if (!isUuid(workId)) throw notFound('Lab work');
  const work = await one<LabWorkRow & { roll_number: string; student_name: string; student_id: string }>(q, `
    SELECT w.*, e.roll_number, u.full_name AS student_name, u.id AS student_id
      FROM lab_work w JOIN enrollments e ON e.id = w.enrollment_id JOIN users u ON u.id = e.student_id
     WHERE w.id = $1 ${lock ? 'FOR UPDATE OF w' : ''}`, [workId]);
  if (!work) throw notFound('Lab work');
  const access = await taskForRequest(req, q, work.task_id);
  if (!access.perms.review) throw notFound('Lab work');
  return { work, ...access };
}

export async function labRoutes(app: FastifyInstance) {
  const { pool, storage } = app.deps;

  // ------------------------------------------------------------------ teacher: steps
  app.put('/tasks/:id/lab-steps', async (req) => {
    const { id } = req.params as { id: string };
    const body = parse(stepsBody, req.body);
    await tx(pool, async (c) => {
      const { task, perms, scope } = await taskForRequest(req, c, id, true);
      assertManage(perms);
      await replaceLabSteps(c, actorOf(req, roleForManage(scope)), task, body.steps);
    });
    return { steps: await listLabSteps(pool, id) };
  });

  // ------------------------------------------------------------------ student
  app.get('/tasks/:id/lab/me', async (req) => {
    const { id } = req.params as { id: string };
    const { task, enrollmentId } = await studentLab(req, pool, id);
    const now = await dbNow(pool);
    const work = await one<LabWorkRow>(pool, 'SELECT * FROM lab_work WHERE task_id = $1 AND enrollment_id = $2', [id, enrollmentId]);
    return { now, editBlock: labEditBlock(task, work, now), ...(await labWorkView(pool, id, work)) };
  });

  app.put('/tasks/:id/lab/steps/:stepId', async (req) => {
    const { id, stepId } = req.params as { id: string; stepId: string };
    const body = parse(z.object({ done: z.boolean() }), req.body);
    await tx(pool, async (c) => {
      const { task, enrollmentId } = await studentLab(req, c, id);
      await activeStep(c, id, stepId);
      const now = await dbNow(c);
      assertEditable(task, await lockLabWork(c, id, enrollmentId), now);
      const work = await startLabWork(c, id, enrollmentId);
      await touchStep(c, work, stepId, { done: body.done });
    });
    return { ok: true };
  });

  app.post('/tasks/:id/lab/steps/:stepId/evidence', {
    config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
  }, async (req, reply) => {
    const { id, stepId } = req.params as { id: string; stepId: string };
    const auth = requireAuth(req);
    const { task, enrollmentId } = await studentLab(req, pool, id);
    const step = await activeStep(pool, id, stepId);
    // Cheap checks before reading the upload; repeated under lock below.
    const pre = await one<LabWorkRow>(pool, 'SELECT * FROM lab_work WHERE task_id = $1 AND enrollment_id = $2', [id, enrollmentId]);
    assertEditable(task, pre, await dbNow(pool));
    const room = async (q: any, workId: string | undefined) => {
      if (!workId) return;
      const n = (await one(q, 'SELECT count(*)::int AS n FROM lab_evidence WHERE lab_work_id = $1 AND step_id = $2 AND removed_at IS NULL', [workId, stepId])).n;
      if (n >= MAX_SHOTS_PER_STEP) throw conflict(`Each step takes at most ${MAX_SHOTS_PER_STEP} screenshots. Remove one first.`);
    };
    await room(pool, pre?.id);
    const settings = await getSettings(pool);
    const result = await handleUpload(app.deps, req, {
      maxBytes: Math.min(MAX_EVIDENCE_MB, settings.max_upload_mb) * 1024 * 1024, allowed: ['png', 'jpg'], purpose: 'lab_evidence', taskId: id, userId: auth.user.id,
    }, (stored) => tx(pool, async (c) => {
      const fresh = (await loadTask(c, id))!;
      assertEditable(fresh, await lockLabWork(c, id, enrollmentId), await dbNow(c));
      const work = await startLabWork(c, id, enrollmentId);
      await room(c, work.id);
      const fileId = await insertFileRow(c, stored, {
        driver: storage.name, purpose: 'lab_evidence', taskId: id, classId: task.class_id, uploadedBy: auth.user.id, retentionDays: settings.file_retention_days,
      });
      const ev = await one(c, 'INSERT INTO lab_evidence (lab_work_id, task_id, step_id, file_id, added_by) VALUES ($1, $2, $3, $4, $5) RETURNING id, added_at',
        [work.id, id, stepId, fileId, auth.user.id]);
      await touchStep(c, work, stepId, {});
      await audit(c, actorOf(req, 'student'), {
        action: 'lab.evidence_added', entityType: 'lab_work', entityId: work.id, classId: task.class_id, taskId: id,
        summary: `Screenshot added to step ${step.sort_order + 1} (“${step.title}”): "${stored.safeName}" (${stored.size} bytes, sha256 ${stored.sha256.slice(0, 12)}…)`,
        after: { evidence_id: ev.id, file_id: fileId, sha256: stored.sha256 },
      });
      return { evidenceId: ev.id, addedAt: ev.added_at, size: stored.size };
    }));
    return reply.status(201).send(result);
  });

  app.delete('/tasks/:id/lab/evidence/:evidenceId', async (req) => {
    const { id, evidenceId } = req.params as { id: string; evidenceId: string };
    if (!isUuid(evidenceId)) throw notFound('Screenshot');
    await tx(pool, async (c) => {
      const { task, enrollmentId } = await studentLab(req, c, id);
      const work = await lockLabWork(c, id, enrollmentId);
      if (!work) throw notFound('Screenshot');
      assertEditable(task, work, await dbNow(c));
      const ev = await one(c, `UPDATE lab_evidence SET removed_at = now(), removed_by = $3 WHERE id = $1 AND lab_work_id = $2 AND removed_at IS NULL
                               RETURNING step_id, file_id`, [evidenceId, work.id, req.auth!.user.id]);
      if (!ev) throw notFound('Screenshot');
      await c.query(`UPDATE files SET status = 'superseded' WHERE id = $1`, [ev.file_id]);
      await touchStep(c, work, ev.step_id, {});
      await audit(c, actorOf(req, 'student'), {
        action: 'lab.evidence_removed', entityType: 'lab_work', entityId: work.id, classId: task.class_id, taskId: id,
        summary: 'Screenshot removed (file kept for the record)', before: { evidence_id: evidenceId, file_id: ev.file_id },
      });
    });
    return { ok: true };
  });

  app.post('/tasks/:id/lab/submit', async (req) => {
    const { id } = req.params as { id: string };
    return tx(pool, async (c) => {
      const { task, enrollmentId } = await studentLab(req, c, id, true);
      const now = await dbNow(c);
      const existing = await lockLabWork(c, id, enrollmentId);
      assertEditable(task, existing, now);
      const work = existing ?? await startLabWork(c, id, enrollmentId);
      const view = await labWorkView(c, id, work);
      const incomplete = view.steps.map((s, i) => ({ s, i })).filter(({ s }) => !s.complete);
      if (!view.steps.length) throw conflict('This practical has no steps yet');
      if (incomplete.length) {
        const details = incomplete.map(({ s, i }) => ({ stepId: s.id, message: `Step ${i + 1}: ${[!s.done && 'not ticked', !s.evidence.length && 'no screenshot'].filter(Boolean).join(', ')}` }));
        throw new AppError(400, 'incomplete', `Finish every step first — ${incomplete.length} still need${incomplete.length === 1 ? 's' : ''} a tick and a screenshot.`, details);
      }
      let late = work.is_late;
      let lateSeconds = work.late_seconds;
      if (work.status === 'in_progress') {
        const t = evaluateTiming(task, now);
        if (!t.accepted) throw deadlinePassed('The final cutoff has passed; submissions are closed');
        late = t.late;
        lateSeconds = t.lateSeconds;
      }
      const attempt = work.attempt + 1;
      await c.query(
        `UPDATE lab_work SET status = 'submitted', attempt = $2, first_submitted_at = coalesce(first_submitted_at, $3), last_submitted_at = $3,
                is_late = $4, late_seconds = $5, updated_at = now() WHERE id = $1`, [work.id, attempt, now, late, lateSeconds]);
      await c.query('INSERT INTO lab_attempts (lab_work_id, attempt, submitted_at, is_late, late_seconds) VALUES ($1, $2, $3, $4, $5)',
        [work.id, attempt, now, late, lateSeconds]);
      await audit(c, actorOf(req, 'student'), {
        action: attempt > 1 ? 'lab.resubmitted' : 'lab.submitted', entityType: 'lab_work', entityId: work.id, classId: task.class_id, taskId: id,
        summary: `${attempt > 1 ? 'Resubmitted' : 'Submitted'} lab practical (attempt ${attempt}, ${view.progress.screenshots} screenshot(s))${late ? ' — late' : ''}`,
        before: { status: work.status }, after: { status: 'submitted', attempt, late },
      });
      await notify(c, [req.auth!.user.id], {
        type: 'lab_submitted', taskId: id, link: `/tasks/${id}`, dedupeKey: `lab-submitted:${work.id}:${attempt}`,
        title: `Practical submitted: ${task.title}`, body: `Attempt ${attempt}${late ? ', after the deadline' : ''}. Your teacher will review it.`,
      });
      return { status: 'submitted', attempt, isLate: late, submittedAt: now };
    });
  });

  // ------------------------------------------------------------------ teacher: review
  /** Every student in the class with their lab progress. Teachers only. */
  app.get('/tasks/:id/lab', async (req) => {
    const { id } = req.params as { id: string };
    const { task, perms } = await taskForRequest(req, pool, id);
    if (task.type !== 'lab') throw notFound('Practical');
    if (!perms.review) throw forbidden();
    const now = await dbNow(pool);
    const total = (await one(pool, 'SELECT count(*)::int AS n FROM lab_steps WHERE task_id = $1 AND is_active', [id])).n;
    const rows = await many(pool, `
      SELECT e.id AS enrollment_id, e.roll_number, u.full_name AS student_name,
             lw.id AS work_id, lw.status AS lab_status, lw.attempt, lw.started_at, lw.last_submitted_at AS lab_submitted_at, lw.is_late AS lab_late,
             lw.late_seconds AS lab_late_seconds, lw.reviewed_at, lw.updated_at,
             (SELECT count(*) FROM lab_step_entries se JOIN lab_steps s ON s.id = se.step_id AND s.is_active
               WHERE se.lab_work_id = lw.id AND se.done
                 AND EXISTS (SELECT 1 FROM lab_evidence ev WHERE ev.lab_work_id = lw.id AND ev.step_id = se.step_id AND ev.removed_at IS NULL))::int AS steps_complete,
             (SELECT count(*) FROM lab_step_entries se JOIN lab_steps s ON s.id = se.step_id AND s.is_active WHERE se.lab_work_id = lw.id AND se.verified)::int AS steps_verified,
             (SELECT count(*) FROM lab_evidence ev WHERE ev.lab_work_id = lw.id AND ev.removed_at IS NULL)::int AS screenshots,
             m.status AS mark_status, m.raw_score, m.final_score, m.penalty_percent
        FROM enrollments e JOIN users u ON u.id = e.student_id
        LEFT JOIN lab_work lw ON lw.task_id = $1 AND lw.enrollment_id = e.id
        LEFT JOIN marks m ON m.task_id = $1 AND m.enrollment_id = e.id
       WHERE e.class_id = $2 AND e.status = 'active'
       ORDER BY length(e.roll_number), e.roll_number`, [id, task.class_id]);
    return {
      now,
      stepsTotal: total,
      canReview: perms.grade,
      students: rows.map((r) => ({
        ...r,
        display_status: workStatus({ ...r, type: 'lab', effective_deadline: task.effective_deadline, final_cutoff: task.final_cutoff }, now),
        ...(perms.viewMarks ? {} : { mark_status: undefined, raw_score: undefined, final_score: undefined, penalty_percent: undefined }),
      })),
    };
  });

  app.get('/lab-work/:id', async (req) => {
    const { id } = req.params as { id: string };
    const { work, task, perms } = await loadWorkForStaff(req, pool, id);
    const view = await labWorkView(pool, task.id, work);
    const mark = perms.viewMarks
      ? await one(pool, `SELECT id, status, raw_score, penalty_percent, final_score, feedback, finalized_at FROM marks WHERE task_id = $1 AND enrollment_id = $2`, [task.id, work.enrollment_id])
      : null;
    // The next submission waiting for review, in roll-number order, for "Review next".
    const queue = await many(pool, `SELECT w.id FROM lab_work w JOIN enrollments e ON e.id = w.enrollment_id
                                      WHERE w.task_id = $1 AND w.status = 'submitted' ORDER BY length(e.roll_number), e.roll_number`, [task.id]);
    const ids = queue.map((q) => q.id as string);
    const next = ids.find((x) => x !== id && ids.indexOf(x) > ids.indexOf(id)) ?? ids.find((x) => x !== id) ?? null;
    return {
      task: { id: task.id, title: task.title, subject_code: task.subject_code, max_marks: perms.viewMarks ? task.max_marks : undefined, effective_deadline: task.effective_deadline, final_cutoff: task.final_cutoff, late_policy: task.late_policy, late_penalty_percent: task.late_penalty_percent, late_penalty_cap_percent: task.late_penalty_cap_percent, status: task.status },
      student: { name: work.student_name, rollNumber: work.roll_number, enrollmentId: work.enrollment_id },
      canReview: perms.grade,
      mark,
      nextAwaiting: next,
      awaitingCount: ids.length,
      ...view,
    };
  });

  app.post('/lab-work/:id/review', async (req) => {
    const { id } = req.params as { id: string };
    const body = parse(reviewBody, req.body);
    return tx(pool, async (c) => {
      const { work, task, perms } = await loadWorkForStaff(req, c, id, true);
      if (!perms.grade) throw forbidden('Only a teacher assigned to this subject can review lab work');
      if (task.status === 'cancelled') throw conflict('This practical was cancelled');
      if (work.status === 'in_progress') throw conflict('The student hasn’t submitted this practical yet');
      if (body.decision === 'returned' && body.remarks.length < 3) throw badRequest('Tell the student what to fix (at least 3 characters)');
      const actor = actorOf(req, 'subject_teacher');
      const steps = await listLabSteps(c, task.id);
      const stepIds = new Set(steps.map((s) => s.id));
      if (body.verifiedStepIds.some((s) => !stepIds.has(s))) throw badRequest('Unknown step');

      // Marks go through the shared draft → reviewed → finalized workflow.
      const row = (await gradingRows(c, task)).find((r) => r.enrollment_id === work.enrollment_id);
      if (!row) throw conflict('This student is no longer enrolled in the class');
      if (body.decision === 'approved') {
        if (body.rawScore !== null && body.rawScore > Number(task.max_marks)) throw badRequest(`Marks can’t be more than ${task.max_marks}`);
        if (row.mark_status === 'finalized') {
          if (body.rawScore !== null && Number(row.raw_score) !== body.rawScore) throw conflict('These marks are already finalised. Use a correction on the Marks tab to change them.');
        } else if (body.rawScore === null) {
          throw badRequest('Enter marks before approving');
        } else {
          await saveDraftMark(c, task, row, body.rawScore, row.feedback ?? '', actor);
        }
      }

      for (const s of steps) {
        const verified = body.verifiedStepIds.includes(s.id);
        await c.query(
          `INSERT INTO lab_step_entries (lab_work_id, task_id, step_id, verified, verified_by, verified_at)
           VALUES ($1, $2, $3, $4, CASE WHEN $4 THEN $5::uuid END, CASE WHEN $4 THEN now() END)
           ON CONFLICT (lab_work_id, step_id) DO UPDATE SET verified = $4,
             verified_by = CASE WHEN $4 THEN $5::uuid END, verified_at = CASE WHEN $4 THEN now() END`,
          [work.id, task.id, s.id, verified, actor.userId]);
      }
      await c.query(`UPDATE lab_work SET status = $2, remarks = $3, reviewed_by = $4, reviewed_at = now(), updated_at = now() WHERE id = $1`,
        [work.id, body.decision, body.remarks, actor.userId]);
      await c.query(`UPDATE lab_attempts SET decision = $3, remarks = $4, reviewed_by = $5, reviewed_at = now() WHERE lab_work_id = $1 AND attempt = $2`,
        [work.id, work.attempt, body.decision, body.remarks, actor.userId]);
      const verifiedCount = body.verifiedStepIds.length;
      await audit(c, actor, {
        action: body.decision === 'approved' ? 'lab.approved' : 'lab.returned', entityType: 'lab_work', entityId: work.id, classId: task.class_id, taskId: task.id,
        summary: `${work.roll_number}: ${body.decision === 'approved' ? 'approved' : 'returned for corrections'} (attempt ${work.attempt}, ${verifiedCount}/${steps.length} steps verified)`,
        reason: body.remarks || null, before: { status: work.status }, after: { status: body.decision },
      });
      // The student sees the decision and remarks — never the marks.
      await notify(c, [work.student_id], body.decision === 'approved'
        ? { type: 'lab_approved', taskId: task.id, link: `/tasks/${task.id}`, dedupeKey: `lab-approved:${work.id}:${work.attempt}`, title: `Approved: ${task.title}`, body: body.remarks }
        : { type: 'lab_returned', taskId: task.id, link: `/tasks/${task.id}`, dedupeKey: `lab-returned:${work.id}:${work.attempt}`, title: `Corrections needed: ${task.title}`, body: body.remarks });
      return { status: body.decision };
    });
  });

  // ------------------------------------------------------------------ screenshots
  /**
   * Streams one screenshot. The student who owns it (while it is current) and the class's teachers
   * may see it; everyone else gets 404 so ids cannot be probed. The content of an id never
   * changes, so browsers may cache it privately — a teacher reviewing many students reloads nothing.
   */
  app.get('/lab-evidence/:id', {
    config: { rateLimit: { max: 600, timeWindow: '1 minute' } },
  }, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!isUuid(id)) throw notFound('Screenshot');
    const ev = await one(pool, `SELECT ev.removed_at, w.task_id, w.enrollment_id, f.storage_key, f.mime_type, f.size_bytes
                                  FROM lab_evidence ev JOIN lab_work w ON w.id = ev.lab_work_id JOIN files f ON f.id = ev.file_id
                                 WHERE ev.id = $1 AND f.status <> 'deleted'`, [id]);
    if (!ev) throw notFound('Screenshot');
    const { perms } = await taskForRequest(req, pool, ev.task_id).catch(() => { throw notFound('Screenshot'); });
    const own = perms.studentEnrollmentId === ev.enrollment_id && !ev.removed_at;
    if (!own && !perms.viewSubmissionFiles) throw notFound('Screenshot');
    let stream;
    try {
      stream = await storage.open(ev.storage_key);
    } catch {
      return reply.status(503).send({ error: { code: 'storage_unavailable', message: 'The screenshot is temporarily unavailable' } });
    }
    return reply
      .header('content-type', ev.mime_type)
      .header('content-length', String(ev.size_bytes))
      .header('content-disposition', 'inline')
      .header('x-content-type-options', 'nosniff')
      .header('cache-control', 'private, max-age=86400, immutable')
      .send(stream);
  });
}
