import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { type Client, type Queryable, dbNow, many, one, tx } from '../db/pool.js';
import { actorOf, parse, requireAuth } from '../http.js';
import { badRequest, conflict, deadlinePassed, forbidden, notFound } from '../lib/errors.js';
import { evaluateTiming } from '../lib/deadlines.js';
import { pptStatus } from '../lib/status.js';
import { publishedGroups } from '../services/allocation/service.js';
import { audit } from '../services/audit.js';
import { notify } from '../services/notifications.js';
import { getSettings } from '../services/settings.js';
import { type TaskRow, assertManage, isUuid, loadTask, roleForManage, taskForRequest } from '../services/tasks.js';
import { handleUpload, insertFileRow } from '../services/uploads.js';

interface SubmissionRow {
  id: string;
  group_id: string;
  status: 'pending' | 'submitted' | 'submitted_late' | 'returned' | 'missing';
  current_version_no: number;
  extra_attempts: number;
  is_late: boolean;
  late_seconds: number;
  correction_due_at: Date | null;
}

/**
 * Decides whether a group may upload at `at` (the server-side receipt time). Called once before
 * the body is read and again inside the locked transaction, so a concurrent extension, return or
 * second upload is always taken into account.
 */
function uploadTiming(task: TaskRow, sub: SubmissionRow, at: Date) {
  if (task.status === 'cancelled' || task.status === 'draft') throw conflict('This task is not accepting submissions');
  const allowed = 1 + task.max_resubmissions + sub.extra_attempts;
  if (sub.current_version_no >= allowed) {
    throw conflict(`No uploads remaining (${allowed} allowed). Ask your teacher to authorise a resubmission.`);
  }
  if (sub.status === 'returned') {
    if (sub.correction_due_at && at > new Date(sub.correction_due_at)) throw deadlinePassed('The correction window for this submission has closed');
    return { correction: true, late: sub.is_late, lateSeconds: sub.late_seconds };
  }
  if (task.status !== 'published') throw deadlinePassed('Submissions for this task are closed');
  const t = evaluateTiming(task, at);
  if (!t.accepted) throw deadlinePassed('The final cutoff has passed; submissions are closed');
  return { correction: false, late: t.late, lateSeconds: t.lateSeconds };
}

async function groupMemberUserIds(q: Queryable, groupId: string): Promise<string[]> {
  return (await many(q, `SELECT e.student_id FROM group_members gm JOIN enrollments e ON e.id = gm.enrollment_id WHERE gm.group_id = $1 AND gm.left_at IS NULL`, [groupId])).map((r) => r.student_id);
}

async function loadSubmissionForStaff(c: Client, req: any, submissionId: string) {
  if (!isUuid(submissionId)) throw notFound('Submission');
  const sub = await one(c, 'SELECT s.*, g.label FROM submissions s JOIN ppt_groups g ON g.id = s.group_id WHERE s.id = $1 FOR UPDATE OF s', [submissionId]);
  if (!sub) throw notFound('Submission');
  const access = await taskForRequest(req, c, sub.task_id);
  return { sub, ...access };
}

export async function submissionRoutes(app: FastifyInstance) {
  const { pool, storage } = app.deps;

  app.post('/tasks/:id/submissions', {
    config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
  }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const auth = requireAuth(req);
    const qy = parse(z.object({ groupId: z.uuid().optional(), note: z.string().trim().max(500).default('') }), req.query);
    const { task, perms } = await taskForRequest(req, pool, id);
    if (task.type !== 'ppt') throw badRequest(task.type === 'lab' ? 'Lab practicals are submitted step by step with screenshots' : 'This task is collected physically by your CR; there is nothing to upload');

    let groupId: string;
    let role: 'student' | 'cr';
    if (qy.groupId) {
      if (!perms.submitOnBehalf) throw forbidden('You are not authorised to upload on behalf of students');
      groupId = qy.groupId;
      role = 'cr';
    } else {
      if (!perms.studentEnrollmentId) throw forbidden('Only students in this class can submit');
      const g = await one(pool, 'SELECT group_id FROM group_members WHERE task_id = $1 AND enrollment_id = $2 AND left_at IS NULL', [id, perms.studentEnrollmentId]);
      if (!g) throw conflict('You have not been allocated to this presentation yet');
      groupId = g.group_id;
      role = 'student';
    }
    const pre = await one<SubmissionRow>(pool, 'SELECT * FROM submissions WHERE group_id = $1 AND task_id = $2', [groupId, id]);
    if (!pre) throw notFound('Group');
    const receivedAt = await dbNow(pool);
    uploadTiming(task, pre, receivedAt);

    const settings = await getSettings(pool);
    const allowed = task.allowed_file_types.filter((k) => settings.allowed_file_types.includes(k));
    const maxBytes = Math.min(task.max_file_size_mb, settings.max_upload_mb) * 1024 * 1024;

    const result = await handleUpload(app.deps, req, { maxBytes, allowed, purpose: 'submission', taskId: id, userId: auth.user.id }, (stored) =>
      tx(pool, async (c) => {
        const sub = await one<SubmissionRow>(c, 'SELECT * FROM submissions WHERE group_id = $1 FOR UPDATE', [groupId]);
        if (!sub) throw notFound('Group');
        if (role === 'student') {
          const member = await one(c, 'SELECT 1 FROM group_members WHERE group_id = $1 AND enrollment_id = $2 AND left_at IS NULL', [groupId, perms.studentEnrollmentId]);
          if (!member) throw forbidden('You are no longer a member of this group');
        } else {
          const active = await one(c, `SELECT 1 FROM ppt_groups WHERE id = $1 AND status = 'active'`, [groupId]);
          if (!active) throw badRequest('That group is no longer active');
        }
        const fresh = (await loadTask(c, id))!;
        const timing = uploadTiming(fresh, sub, receivedAt);
        const fileId = await insertFileRow(c, stored, {
          driver: storage.name, purpose: 'submission', taskId: id, classId: task.class_id, uploadedBy: auth.user.id, retentionDays: settings.file_retention_days,
        });
        const versionNo = sub.current_version_no + 1;
        await c.query(
          `INSERT INTO submission_versions (submission_id, version_no, file_id, uploaded_by, uploaded_by_role, on_behalf, is_correction, submitted_at, is_late, late_seconds, note)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [sub.id, versionNo, fileId, auth.user.id, role, role === 'cr', timing.correction, receivedAt, timing.late, timing.lateSeconds, qy.note],
        );
        if (sub.current_version_no > 0) {
          await c.query(`UPDATE files SET status = 'superseded' WHERE id = (SELECT file_id FROM submission_versions WHERE submission_id = $1 AND version_no = $2)`, [sub.id, sub.current_version_no]);
        }
        await c.query(
          `UPDATE submissions SET status = $2, is_late = $3, late_seconds = $4, current_version_no = $5,
                  first_submitted_at = coalesce(first_submitted_at, $6), last_submitted_at = $6, correction_due_at = NULL,
                  accepted_at = NULL, accepted_by = NULL, updated_at = now()
            WHERE id = $1`,
          [sub.id, timing.late ? 'submitted_late' : 'submitted', timing.late, timing.lateSeconds, versionNo, receivedAt],
        );
        const label = (await one(c, 'SELECT label FROM ppt_groups WHERE id = $1', [groupId])).label;
        await audit(c, actorOf(req, role), {
          action: versionNo > 1 ? 'submission.resubmitted' : 'submission.uploaded', entityType: 'submission', entityId: sub.id, classId: task.class_id, taskId: id,
          summary: `${role === 'cr' ? 'CR uploaded on behalf of' : 'Uploaded for'} ${task.ppt_mode === 'group' ? `group ${label}` : label}: v${versionNo} "${stored.safeName}"${timing.late ? ' (late)' : ''}${timing.correction ? ' (correction)' : ''}`,
          before: { version: sub.current_version_no, status: sub.status },
          after: { version: versionNo, file_id: fileId, sha256: stored.sha256, size: stored.size, submitted_at: receivedAt, late: timing.late },
        });
        await notify(c, await groupMemberUserIds(c, groupId), {
          type: 'submission_received', taskId: id, link: `/tasks/${id}`, dedupeKey: `submission:${sub.id}:v${versionNo}`,
          title: `Submission received: ${task.title}`,
          body: `Version ${versionNo} uploaded by ${auth.user.full_name}${timing.late ? ' after the deadline' : ''}. SHA-256 ${stored.sha256.slice(0, 16)}…`,
        });
        return { submissionId: sub.id, versionNo, submittedAt: receivedAt, isLate: timing.late, sha256: stored.sha256, size: stored.size, fileName: stored.safeName };
      }),
    );
    return reply.status(201).send(result);
  });

  app.get('/tasks/:id/submissions', async (req) => {
    const { id } = req.params as { id: string };
    const { task, perms } = await taskForRequest(req, pool, id);
    if (!perms.viewRoster) throw forbidden();
    const now = await dbNow(pool);
    const groups = await publishedGroups(pool, id);
    return {
      now,
      canViewFiles: perms.viewSubmissionFiles,
      groups: groups.map((g: any) => ({ ...g, display_status: pptStatus(task, g.submission_status, now) })),
    };
  });

  app.get('/submissions/:id/versions', async (req) => {
    const { id } = req.params as { id: string };
    if (!isUuid(id)) throw notFound('Submission');
    const sub = await one(pool, 'SELECT id, task_id FROM submissions WHERE id = $1', [id]);
    if (!sub) throw notFound('Submission');
    const { perms } = await taskForRequest(req, pool, sub.task_id);
    if (!perms.viewSubmissionFiles) throw forbidden();
    return {
      versions: await many(pool, `SELECT v.version_no, v.submitted_at, v.is_late, v.late_seconds, v.on_behalf, v.is_correction, v.note, v.uploaded_by_role,
                                         u.full_name AS uploaded_by_name, f.id AS file_id, f.safe_name, f.size_bytes, f.sha256, f.detected_type
                                    FROM submission_versions v JOIN users u ON u.id = v.uploaded_by JOIN files f ON f.id = v.file_id
                                   WHERE v.submission_id = $1 ORDER BY v.version_no DESC`, [id]),
    };
  });

  app.post('/submissions/:id/return', async (req) => {
    const { id } = req.params as { id: string };
    const body = parse(z.object({
      reason: z.string().trim().min(3).max(1000),
      correctionDueAt: z.iso.datetime({ offset: true }).transform((s) => new Date(s)),
    }), req.body);
    await tx(pool, async (c) => {
      const { sub, task, perms, scope } = await loadSubmissionForStaff(c, req, id);
      assertManage(perms);
      if (!['submitted', 'submitted_late'].includes(sub.status)) throw conflict('Only received submissions can be returned for correction');
      if (body.correctionDueAt <= (await dbNow(c))) throw badRequest('The correction due date must be in the future');
      await c.query(
        `UPDATE submissions SET status = 'returned', extra_attempts = extra_attempts + 1, returned_reason = $2, returned_by = $3, returned_at = now(),
                correction_due_at = $4, accepted_at = NULL, accepted_by = NULL, updated_at = now() WHERE id = $1`,
        [id, body.reason, req.auth!.user.id, body.correctionDueAt],
      );
      await audit(c, actorOf(req, roleForManage(scope)), {
        action: 'submission.returned', entityType: 'submission', entityId: id, classId: task.class_id, taskId: task.id, reason: body.reason,
        summary: `Returned ${sub.label} for correction (one additional upload authorised, due ${body.correctionDueAt.toISOString()})`,
        before: { status: sub.status }, after: { status: 'returned' },
      });
      await notify(c, await groupMemberUserIds(c, sub.group_id), {
        type: 'submission_returned', taskId: task.id, link: `/tasks/${task.id}`, dedupeKey: `returned:${id}:v${sub.current_version_no}`,
        title: `Returned for correction: ${task.title}`, body: body.reason,
      });
    });
    return { ok: true };
  });

  app.post('/submissions/:id/accept', async (req) => {
    const { id } = req.params as { id: string };
    await tx(pool, async (c) => {
      const { sub, task, perms, scope } = await loadSubmissionForStaff(c, req, id);
      assertManage(perms);
      if (!['submitted', 'submitted_late'].includes(sub.status)) throw conflict('Only received submissions can be accepted');
      if (sub.accepted_at) return;
      await c.query('UPDATE submissions SET accepted_at = now(), accepted_by = $2, updated_at = now() WHERE id = $1', [id, req.auth!.user.id]);
      await audit(c, actorOf(req, roleForManage(scope)), {
        action: 'submission.accepted', entityType: 'submission', entityId: id, classId: task.class_id, taskId: task.id,
        summary: `Accepted ${sub.label} v${sub.current_version_no}`,
      });
      await notify(c, await groupMemberUserIds(c, sub.group_id), {
        type: 'submission_accepted', taskId: task.id, link: `/tasks/${task.id}`, dedupeKey: `accepted:${id}:v${sub.current_version_no}`,
        title: `Submission accepted: ${task.title}`, body: `Version ${sub.current_version_no} was accepted for grading.`,
      });
    });
    return { ok: true };
  });
}
