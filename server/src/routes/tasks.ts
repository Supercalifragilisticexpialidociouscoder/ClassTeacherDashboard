import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { taskPermissions } from '../authz/access.js';
import { ROLES, type Role } from '../authz/grants.js';
import { dbNow, many, one, tx } from '../db/pool.js';
import { actorOf, parse, requireAuth } from '../http.js';
import { badRequest, forbidden, notFound } from '../lib/errors.js';
import { KNOWN_KINDS } from '../lib/fileType.js';
import { LAB_COLS, LAB_JOIN, OUTSTANDING, TASK_TYPES, type TaskType, isPhysical, workStatus } from '../lib/status.js';
import { audit } from '../services/audit.js';
import { notify, studentUserIdsOfClass } from '../services/notifications.js';
import { taskScopeSql } from '../services/scopes.js';
import { getSettings } from '../services/settings.js';
import { studentWork } from '../services/studentWork.js';
import {
  TYPE_NAME, type TaskInput, allocationPublished, assertManage, cancelTask, createTask, extendDeadline, isUuid, listTopics,
  loadTask, publishTask, replaceTopics, roleForManage, taskForRequest, updateTask,
} from '../services/tasks.js';
import { listLabSteps } from '../services/lab.js';
import { handleUpload, insertFileRow } from '../services/uploads.js';

const isoDate = z.iso.datetime({ offset: true }).transform((s) => new Date(s));
const reason = z.string().trim().min(3, 'A reason of at least 3 characters is required').max(1000);

const taskBody = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().max(5000).default(''),
  instructions: z.string().max(10000).default(''),
  gradingCriteria: z.string().max(5000).default(''),
  maxMarks: z.number().positive().max(1000),
  publishAt: isoDate.nullable().default(null),
  deadline: isoDate,
  finalCutoff: isoDate,
  latePolicy: z.enum(['no_penalty', 'flat_percent', 'percent_per_day']).default('no_penalty'),
  latePenaltyPercent: z.number().min(0).max(100).default(0),
  latePenaltyCapPercent: z.number().min(0).max(100).default(100),
  missingPolicy: z.enum(['none', 'propose_zero']).default('none'),
  allowedFileTypes: z.array(z.enum(KNOWN_KINDS as [string, ...string[]])).max(10).default(['pdf', 'pptx']),
  maxFileSizeMb: z.number().int().min(1).max(500).default(25),
  maxResubmissions: z.number().int().min(0).max(20).default(1),
  ppt: z.object({
    mode: z.enum(['individual', 'group']),
    selectionMode: z.enum(['auto', 'student_choice', 'hybrid']).default('auto'),
    groupMinSize: z.number().int().min(1).max(50).nullable().optional(),
    groupMaxSize: z.number().int().min(1).max(50).nullable().optional(),
    groupTargetSize: z.number().int().min(1).max(50).nullable().optional(),
    remainderPolicy: z.enum(['distribute', 'separate_group', 'teacher_manual']).default('distribute'),
    balancePolicy: z.enum(['even', 'random']).default('even'),
    selectionClosesAt: isoDate.nullable().optional(),
  }).optional(),
});

const createBody = taskBody.extend({ classSubjectId: z.uuid(), type: z.enum(TASK_TYPES as [TaskType, ...TaskType[]]) });
const updateBody = taskBody.extend({ version: z.number().int().positive() });
const listQuery = z.object({
  as: z.enum(ROLES as [Role, ...Role[]]).optional(),
  type: z.enum(TASK_TYPES as [TaskType, ...TaskType[]]).optional(),
  status: z.enum(['draft', 'published', 'closed', 'cancelled']).optional(),
  classId: z.uuid().optional(),
  classSubjectId: z.uuid().optional(),
  q: z.string().trim().max(100).optional(),
});
const topicsBody = z.object({
  topics: z.array(z.object({
    id: z.uuid().optional(),
    title: z.string().trim().min(1).max(300),
    description: z.string().max(2000).default(''),
    capacity: z.number().int().positive().max(1000).nullable().default(null),
    selectable: z.boolean().default(true),
  })).max(500),
});

export async function taskRoutes(app: FastifyInstance) {
  const { pool, storage } = app.deps;

  app.get('/tasks', async (req) => {
    const auth = requireAuth(req);
    const qy = parse(listQuery, req.query);
    const scope = taskScopeSql(auth.grants, qy.as, 1);
    const params: unknown[] = [...scope.params];
    const filters: string[] = [scope.sql];
    const add = (sql: string, v: unknown) => { params.push(v); filters.push(sql.replace('?', `$${params.length}`)); };
    if (qy.type) add('t.type = ?', qy.type);
    if (qy.status) add('t.status = ?', qy.status);
    if (qy.classId) add('cs.class_id = ?', qy.classId);
    if (qy.classSubjectId) add('t.class_subject_id = ?', qy.classSubjectId);
    if (qy.q) add(`t.title ILIKE '%' || ? || '%'`, qy.q);
    const rows = await many(pool, `
      SELECT t.id, t.type, t.title, t.status, t.published_at, t.publish_at, t.original_deadline, t.effective_deadline, t.final_cutoff,
             t.max_marks, t.class_subject_id, cs.class_id, s.code AS subject_code, s.name AS subject_name, c.name AS class_name,
             c.academic_year, d.code AS department_code, pc.mode AS ppt_mode, pc.selection_mode,
             (SELECT count(*) FROM enrollments e WHERE e.class_id = cs.class_id AND e.status = 'active')::int AS student_count,
             (SELECT count(*) FROM ppt_groups g WHERE g.task_id = t.id AND g.status = 'active')::int AS groups_total,
             (SELECT count(*) FROM submissions sb JOIN ppt_groups g ON g.id = sb.group_id
               WHERE sb.task_id = t.id AND g.status = 'active' AND sb.status IN ('submitted','submitted_late','returned'))::int AS groups_submitted,
             (SELECT count(*) FROM collection_entries ce WHERE ce.task_id = t.id AND ce.status <> 'not_collected')::int AS collected,
             (SELECT count(*) FROM collection_entries ce WHERE ce.task_id = t.id AND ce.status = 'verified')::int AS verified,
             (SELECT count(*) FROM collection_entries ce WHERE ce.task_id = t.id AND ce.status = 'correction_required')::int AS corrections,
             (SELECT count(*) FROM lab_work lw WHERE lw.task_id = t.id AND lw.status <> 'in_progress')::int AS lab_received,
             (SELECT count(*) FROM lab_work lw WHERE lw.task_id = t.id AND lw.status = 'submitted')::int AS lab_awaiting,
             (SELECT count(*) FROM lab_work lw WHERE lw.task_id = t.id AND lw.status = 'approved')::int AS lab_approved,
             (SELECT count(*) FROM lab_work lw WHERE lw.task_id = t.id AND lw.status = 'returned')::int AS lab_returned,
             (SELECT count(*) FROM lab_steps ls WHERE ls.task_id = t.id AND ls.is_active)::int AS lab_steps,
             (SELECT count(*) FROM marks m WHERE m.task_id = t.id AND m.status = 'draft' AND m.raw_score IS NOT NULL)::int AS marks_draft,
             (SELECT count(*) FROM marks m WHERE m.task_id = t.id AND m.status = 'reviewed')::int AS marks_reviewed,
             (SELECT count(*) FROM marks m WHERE m.task_id = t.id AND m.status = 'finalized')::int AS marks_finalized,
             EXISTS (SELECT 1 FROM allocation_versions av WHERE av.task_id = t.id) AS allocation_published,
             (SELECT count(*) FROM enrollments e
                LEFT JOIN group_members gm ON gm.task_id = t.id AND gm.enrollment_id = e.id AND gm.left_at IS NULL
                LEFT JOIN submissions sb ON sb.group_id = gm.group_id
                LEFT JOIN collection_entries ce ON ce.task_id = t.id AND ce.enrollment_id = e.id
                LEFT JOIN lab_work lw ON lw.task_id = t.id AND lw.enrollment_id = e.id
                LEFT JOIN marks m ON m.task_id = t.id AND m.enrollment_id = e.id AND m.raw_score IS NOT NULL
               WHERE e.class_id = cs.class_id AND e.status = 'active'
                 AND CASE t.type WHEN 'ppt' THEN m.id IS NULL AND sb.status IN ('submitted', 'submitted_late', 'returned')
                                 WHEN 'record' THEN m.id IS NULL AND ce.status = 'verified'
                                 -- Lab work waits on the teacher until it is reviewed (approving records the mark).
                                 WHEN 'lab' THEN lw.status = 'submitted' OR (lw.status = 'approved' AND m.id IS NULL)
                                 ELSE m.id IS NULL AND ce.status IN ('collected', 'verified') END)::int AS to_grade,
             (SELECT tf.file_id FROM task_files tf WHERE tf.task_id = t.id AND tf.is_current AND tf.kind IN ('question_paper', 'instructions')
               ORDER BY tf.kind LIMIT 1) AS paper_file_id
        FROM tasks t
        JOIN class_subjects cs ON cs.id = t.class_subject_id
        JOIN subjects s ON s.id = cs.subject_id
        JOIN class_sections c ON c.id = cs.class_id
        JOIN departments d ON d.id = c.department_id
        LEFT JOIN ppt_configs pc ON pc.task_id = t.id
       WHERE ${filters.join(' AND ')}
       ORDER BY t.effective_deadline DESC
       LIMIT 500`, params);

    const visible = rows.map((r) => ({ ...r, perms: taskPermissions(auth.grants, r).perms })).filter((r) => r.perms.view);
    const enrollmentIds = visible.map((r) => r.perms.studentEnrollmentId).filter(Boolean) as string[];
    const now = await dbNow(pool);
    const work = qy.as === 'student' || (!qy.as && enrollmentIds.length)
      ? new Map((await studentWork(pool, [...new Set(enrollmentIds)], now, visible.map((r) => r.id))).map((w) => [w.taskId, w]))
      : new Map();
    // Staff-only aggregates are removed for viewers without roster access.
    return {
      now,
      tasks: visible.map((r) => {
        const base = { ...r, my: work.get(r.id) ?? null };
        if (!r.perms.viewRoster) {
          for (const k of ['groups_submitted', 'collected', 'verified', 'corrections', 'marks_draft', 'marks_reviewed', 'marks_finalized']) delete (base as any)[k];
        }
        // Lab progress is between the student and the teacher; CRs have no role in it.
        if (!r.perms.review) for (const k of ['lab_received', 'lab_awaiting', 'lab_approved', 'lab_returned']) delete (base as any)[k];
        // Marks — including how many a task is out of — are for teachers only.
        if (!r.perms.viewMarks) for (const k of ['max_marks', 'marks_draft', 'marks_reviewed', 'marks_finalized', 'to_grade']) delete (base as any)[k];
        return base;
      }),
    };
  });

  app.post('/tasks', async (req, reply) => {
    const auth = requireAuth(req);
    const body = parse(createBody, req.body);
    const teaching = auth.grants.teaching.find((t) => t.classSubjectId === body.classSubjectId);
    if (!teaching) throw forbidden('You are not assigned to teach this subject for this class');
    const id = await tx(pool, (c) => createTask(c, actorOf(req, 'subject_teacher'), body.classSubjectId, body.type, body as TaskInput));
    return reply.status(201).send({ id });
  });

  app.get('/tasks/:id', async (req) => {
    const { id } = req.params as { id: string };
    const { task, perms } = await taskForRequest(req, pool, id);
    const now = await dbNow(pool);
    const [files, deadlineChanges, topics, published, steps] = await Promise.all([
      many(pool, `SELECT tf.id, tf.kind, tf.title, tf.added_at, f.id AS file_id, f.safe_name, f.size_bytes, f.detected_type
                    FROM task_files tf JOIN files f ON f.id = tf.file_id WHERE tf.task_id = $1 AND tf.is_current ORDER BY tf.kind, tf.added_at`, [id]),
      many(pool, `SELECT dc.*, u.full_name AS changed_by_name FROM deadline_changes dc JOIN users u ON u.id = dc.changed_by
                   WHERE dc.task_id = $1 ORDER BY dc.changed_at`, [id]),
      task.type === 'ppt' ? listTopics(pool, id) : Promise.resolve([]),
      task.type === 'ppt' ? allocationPublished(pool, id) : Promise.resolve(false),
      task.type === 'lab' ? listLabSteps(pool, id) : Promise.resolve([]),
    ]);
    const my = perms.studentEnrollmentId ? (await studentWork(pool, [perms.studentEnrollmentId], now, [id]))[0] ?? null : null;
    // Who to hand physical work to: the CRs covering this class and subject (names only).
    const crs = isPhysical(task.type) && task.published_at
      ? (await many(pool, `SELECT DISTINCT u.full_name FROM cr_assignments a JOIN users u ON u.id = a.user_id
                             JOIN user_roles r ON r.user_id = a.user_id AND r.role = 'cr'
                            WHERE a.class_id = $1 AND (a.class_subject_id IS NULL OR a.class_subject_id = $2) ORDER BY u.full_name`,
          [task.class_id, task.class_subject_id])).map((r) => r.full_name as string)
      : [];
    return {
      now,
      task: { ...task, created_by: undefined, max_marks: perms.viewMarks ? task.max_marks : undefined },
      perms,
      files,
      deadlineChanges: deadlineChanges.map((d) => ({ ...d, changed_by: undefined })),
      topics: perms.viewRoster || published || task.selection_mode !== 'auto' ? topics : [],
      allocationPublished: published,
      steps,
      my,
      crs,
    };
  });

  app.put('/tasks/:id', async (req) => {
    const { id } = req.params as { id: string };
    const body = parse(updateBody, req.body);
    await tx(pool, async (c) => {
      const { task, perms, scope } = await taskForRequest(req, c, id, true);
      assertManage(perms);
      await updateTask(c, actorOf(req, roleForManage(scope)), task, body as TaskInput, body.version);
    });
    return { ok: true };
  });

  app.post('/tasks/:id/publish', async (req) => {
    const { id } = req.params as { id: string };
    await tx(pool, async (c) => {
      const { task, perms, scope } = await taskForRequest(req, c, id, true);
      assertManage(perms);
      await publishTask(c, actorOf(req, roleForManage(scope)), task);
    });
    return { ok: true };
  });

  app.post('/tasks/:id/cancel', async (req) => {
    const { id } = req.params as { id: string };
    const body = parse(z.object({ reason }), req.body);
    await tx(pool, async (c) => {
      const { task, perms, scope } = await taskForRequest(req, c, id, true);
      assertManage(perms);
      await cancelTask(c, actorOf(req, roleForManage(scope)), task, body.reason);
    });
    return { ok: true };
  });

  app.post('/tasks/:id/deadline', async (req) => {
    const { id } = req.params as { id: string };
    const body = parse(z.object({ effectiveDeadline: isoDate, finalCutoff: isoDate, reason }), req.body);
    await tx(pool, async (c) => {
      const { task, perms, scope } = await taskForRequest(req, c, id, true);
      assertManage(perms);
      const actor = actorOf(req, roleForManage(scope)) as ReturnType<typeof actorOf> & { userId: string };
      await extendDeadline(c, actor, task, body.effectiveDeadline, body.finalCutoff, body.reason);
    });
    return { ok: true };
  });

  app.put('/tasks/:id/topics', async (req) => {
    const { id } = req.params as { id: string };
    const body = parse(topicsBody, req.body);
    await tx(pool, async (c) => {
      const { task, perms, scope } = await taskForRequest(req, c, id, true);
      assertManage(perms);
      await replaceTopics(c, actorOf(req, roleForManage(scope)), task, body.topics);
    });
    return { topics: await listTopics(pool, id) };
  });

  // Question papers, instruction PDFs and reference material.
  app.post('/tasks/:id/files', {
    config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
  }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const qy = parse(z.object({ kind: z.enum(['question_paper', 'instructions', 'reference']), title: z.string().trim().max(200).default('') }), req.query);
    const auth = requireAuth(req);
    const { task, perms, scope } = await taskForRequest(req, pool, id);
    assertManage(perms);
    if (task.status === 'cancelled') throw badRequest('Cannot attach files to a cancelled task');
    const settings = await getSettings(pool);
    const role = roleForManage(scope);
    const result = await handleUpload(app.deps, req, {
      maxBytes: settings.max_upload_mb * 1024 * 1024,
      allowed: qy.kind === 'reference' ? settings.allowed_file_types : ['pdf'],
      purpose: qy.kind === 'reference' ? 'reference' : 'question_paper',
      taskId: id,
      userId: auth.user.id,
    }, (stored) => tx(pool, async (c) => {
      await loadTask(c, id, true);
      const fileId = await insertFileRow(c, stored, {
        driver: storage.name, purpose: qy.kind === 'reference' ? 'reference' : 'question_paper', taskId: id, classId: task.class_id,
        uploadedBy: auth.user.id, retentionDays: settings.file_retention_days,
      });
      let replaced: string | null = null;
      if (qy.kind !== 'reference') {
        const prev = await one(c, `UPDATE task_files SET is_current = false, replaced_at = now(), replaced_by = $3
                                    WHERE task_id = $1 AND kind = $2 AND is_current RETURNING file_id`, [id, qy.kind, auth.user.id]);
        if (prev) {
          replaced = prev.file_id;
          await c.query(`UPDATE files SET status = 'superseded' WHERE id = $1`, [prev.file_id]);
        }
      }
      const tf = await one(c, `INSERT INTO task_files (task_id, file_id, kind, title, added_by) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [id, fileId, qy.kind, qy.title || stored.safeName, auth.user.id]);
      await audit(c, actorOf(req, role), {
        action: replaced ? 'task.file_replaced' : 'task.file_added', entityType: 'file', entityId: fileId, classId: task.class_id, taskId: id,
        summary: `${replaced ? 'Replaced' : 'Added'} ${qy.kind.replace('_', ' ')} "${stored.safeName}" (${stored.size} bytes, sha256 ${stored.sha256.slice(0, 12)}…)`,
        before: replaced ? { file_id: replaced } : undefined, after: { file_id: fileId, sha256: stored.sha256, size: stored.size },
      });
      if (task.published_at && qy.kind !== 'reference') {
        await notify(c, await studentUserIdsOfClass(c, task.class_id), {
          type: 'task_published', taskId: id, link: `/tasks/${id}`, dedupeKey: `task-file:${fileId}`,
          title: `${replaced ? 'Updated' : 'New'} ${qy.kind === 'question_paper' ? 'question paper' : 'instructions'}: ${task.title}`,
        });
      }
      return { taskFileId: tf.id, fileId };
    }));
    return reply.status(201).send(result);
  });

  app.delete('/tasks/:id/files/:taskFileId', async (req) => {
    const { id, taskFileId } = req.params as { id: string; taskFileId: string };
    if (!isUuid(taskFileId)) throw notFound('File');
    await tx(pool, async (c) => {
      const { task, perms, scope } = await taskForRequest(req, c, id, true);
      assertManage(perms);
      const tf = await one(c, `UPDATE task_files SET is_current = false, replaced_at = now(), replaced_by = $3
                                WHERE id = $1 AND task_id = $2 AND is_current RETURNING file_id, kind`, [taskFileId, id, req.auth!.user.id]);
      if (!tf) throw notFound('File');
      if (task.published_at && tf.kind !== 'reference') {
        const remaining = await one(c, `SELECT 1 FROM task_files WHERE task_id = $1 AND is_current AND kind IN ('question_paper','instructions')`, [id]);
        if (!remaining && task.type !== 'ppt') throw badRequest('A published task must keep its question paper; upload a replacement instead');
      }
      await c.query(`UPDATE files SET status = 'superseded' WHERE id = $1`, [tf.file_id]);
      await audit(c, actorOf(req, roleForManage(scope)), { action: 'task.file_removed', entityType: 'file', entityId: tf.file_id, classId: task.class_id, taskId: id, summary: `Removed ${tf.kind} file from "${task.title}" (retained for audit)` });
    });
    return { ok: true };
  });

  app.get('/tasks/:id/activity', async (req) => {
    const { id } = req.params as { id: string };
    const { perms } = await taskForRequest(req, pool, id);
    if (!perms.review && !perms.manage) throw forbidden();
    const rows = await many(pool, `SELECT a.id, a.occurred_at, a.actor_role, a.action, a.entity_type, a.summary, a.reason, a.before, a.after, u.full_name AS actor_name
                                     FROM audit_events a LEFT JOIN users u ON u.id = a.actor_id
                                    WHERE a.task_id = $1 ORDER BY a.occurred_at DESC LIMIT 300`, [id]);
    return { events: rows };
  });

  /** CRs and teachers can nudge students whose work is still outstanding (at most once per student per day). */
  app.post('/tasks/:id/reminders', {
    config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
  }, async (req) => {
    const { id } = req.params as { id: string };
    const body = parse(z.object({ enrollmentIds: z.array(z.uuid()).max(500).optional(), message: z.string().trim().max(500).default('') }), req.body);
    const { task, perms, scope } = await taskForRequest(req, pool, id);
    if (!(perms.manage || (perms.viewRoster && scope.cr))) throw forbidden();
    if (task.status !== 'published') throw badRequest('Reminders can only be sent for open tasks');
    const now = await dbNow(pool);
    const rows = await many(pool, `
      SELECT e.id AS enrollment_id, e.student_id, sb.status AS submission_status, ce.status AS collection_status, ${LAB_COLS}
        FROM enrollments e
        LEFT JOIN group_members gm ON gm.task_id = $1 AND gm.enrollment_id = e.id AND gm.left_at IS NULL
        LEFT JOIN submissions sb ON sb.group_id = gm.group_id
        LEFT JOIN collection_entries ce ON ce.task_id = $1 AND ce.enrollment_id = e.id
        ${LAB_JOIN('$1', 'e.id')}
       WHERE e.class_id = $2 AND e.status = 'active'`, [id, task.class_id]);
    const targets = rows.filter((r) => {
      if (body.enrollmentIds && !body.enrollmentIds.includes(r.enrollment_id)) return false;
      const s = workStatus({ ...r, type: task.type, effective_deadline: task.effective_deadline, final_cutoff: task.final_cutoff }, now);
      return OUTSTANDING.includes(s) && s !== 'awaiting_allocation';
    });
    const day = now.toISOString().slice(0, 10);
    const role = scope.teacher ? 'subject_teacher' : 'cr';
    let sent = 0;
    await tx(pool, async (c) => {
      for (const t of targets) {
        sent += await notify(c, [t.student_id], {
          type: 'reminder', taskId: id, link: `/tasks/${id}`, dedupeKey: `reminder:${id}:${day}`,
          title: `Reminder: ${task.title}`, body: body.message || `Your ${TYPE_NAME[task.type].toLowerCase()} for ${task.subject_code} is still outstanding.`,
        });
      }
      await audit(c, actorOf(req, role), { action: 'task.reminders_sent', entityType: 'task', entityId: id, classId: task.class_id, taskId: id, summary: `Sent ${sent} reminder(s) (${targets.length - sent} already reminded today)` });
    });
    return { sent, alreadyRemindedToday: targets.length - sent };
  });

}
