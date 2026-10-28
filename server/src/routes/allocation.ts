import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { many, one, tx } from '../db/pool.js';
import { actorOf, parse, requireAuth } from '../http.js';
import { badRequest, forbidden, notFound } from '../lib/errors.js';
import {
  allocationView, autoFillTopics, changeAllocation, discardDraft, editDraft, generateDraft, publishDraft, selectTopic,
} from '../services/allocation/service.js';
import { assertManage, roleForManage, taskForRequest } from '../services/tasks.js';

const reason = z.string().trim().min(3, 'A reason is required for changes after publication').max(1000);

const draftOp = z.discriminatedUnion('op', [
  z.object({ op: z.literal('move'), enrollmentId: z.uuid(), toGroupKey: z.string().max(80).nullable() }),
  z.object({ op: z.literal('setTopic'), groupKey: z.string().max(80), topicId: z.uuid().nullable() }),
  z.object({ op: z.literal('addGroup') }),
  z.object({ op: z.literal('removeGroup'), groupKey: z.string().max(80) }),
]);

const change = z.discriminatedUnion('op', [
  z.object({ op: z.literal('move'), enrollmentId: z.uuid(), toGroupId: z.union([z.uuid(), z.literal('new')]) }),
  z.object({ op: z.literal('setTopic'), groupId: z.uuid(), topicId: z.uuid().nullable() }),
]);

type ManageActor = ReturnType<typeof actorOf> & { userId: string };

export async function allocationRoutes(app: FastifyInstance) {
  const { pool } = app.deps;

  app.get('/tasks/:id/allocation', async (req) => {
    const { id } = req.params as { id: string };
    const { task, perms } = await taskForRequest(req, pool, id);
    if (task.type !== 'ppt') throw badRequest('Not a PPT task');
    if (!perms.viewRoster) throw forbidden();
    return allocationView(pool, task, perms.manage);
  });

  app.post('/tasks/:id/allocation/draft', async (req) => {
    const { id } = req.params as { id: string };
    const body = parse(z.object({ seed: z.string().trim().min(1).max(64).optional() }), req.body);
    const result = await tx(pool, async (c) => {
      const { task, perms, scope } = await taskForRequest(req, c, id, true);
      assertManage(perms);
      return generateDraft(c, actorOf(req, roleForManage(scope)) as ManageActor, task, body.seed);
    });
    return { warnings: result.warnings, exceptions: result.exceptions, unusedTopicIds: result.unusedTopicIds };
  });

  app.patch('/tasks/:id/allocation/draft', async (req) => {
    const { id } = req.params as { id: string };
    const op = parse(draftOp, req.body);
    await tx(pool, async (c) => {
      const { task, perms, scope } = await taskForRequest(req, c, id, true);
      assertManage(perms);
      await editDraft(c, actorOf(req, roleForManage(scope)) as ManageActor, task, op);
    });
    return { ok: true };
  });

  app.delete('/tasks/:id/allocation/draft', async (req) => {
    const { id } = req.params as { id: string };
    await tx(pool, async (c) => {
      const { task, perms, scope } = await taskForRequest(req, c, id, true);
      assertManage(perms);
      await discardDraft(c, actorOf(req, roleForManage(scope)), task);
    });
    return { ok: true };
  });

  app.post('/tasks/:id/allocation/publish', async (req) => {
    const { id } = req.params as { id: string };
    const body = parse(z.object({ acceptExceptions: z.boolean().default(false) }), req.body);
    return tx(pool, async (c) => {
      const { task, perms, scope } = await taskForRequest(req, c, id, true);
      assertManage(perms);
      return publishDraft(c, actorOf(req, roleForManage(scope)) as ManageActor, task, body.acceptExceptions);
    });
  });

  app.post('/tasks/:id/allocation/changes', async (req) => {
    const { id } = req.params as { id: string };
    const body = parse(z.object({ change, reason }), req.body);
    return tx(pool, async (c) => {
      const { task, perms, scope } = await taskForRequest(req, c, id, true);
      assertManage(perms);
      return changeAllocation(c, actorOf(req, roleForManage(scope)) as ManageActor, task, body.change, body.reason);
    });
  });

  app.post('/tasks/:id/allocation/auto-fill', async (req) => {
    const { id } = req.params as { id: string };
    return tx(pool, async (c) => {
      const { task, perms, scope } = await taskForRequest(req, c, id, true);
      assertManage(perms);
      return autoFillTopics(c, actorOf(req, roleForManage(scope)) as ManageActor, task);
    });
  });

  app.get('/tasks/:id/allocation/versions/:no', async (req) => {
    const { id, no } = req.params as { id: string; no: string };
    const { perms } = await taskForRequest(req, pool, id);
    if (!perms.viewRoster) throw forbidden();
    const v = await one(pool, 'SELECT version_no, kind, reason, snapshot, created_at FROM allocation_versions WHERE task_id = $1 AND version_no = $2', [id, Number(no) || 0]);
    if (!v) throw notFound('Allocation version');
    return v;
  });

  app.post('/tasks/:id/topic-selection', {
    config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
  }, async (req) => {
    const { id } = req.params as { id: string };
    const body = parse(z.object({ topicId: z.uuid() }), req.body);
    const auth = requireAuth(req);
    return tx(pool, async (c) => {
      // Lock order: group row, then topic row (see selectTopic). The task row is not locked so
      // selections for different topics proceed in parallel.
      const { task, perms } = await taskForRequest(req, c, id);
      if (!perms.studentEnrollmentId) throw forbidden('Only students in this class can choose topics');
      return selectTopic(c, { ...actorOf(req, 'student'), userId: auth.user.id }, task, perms.studentEnrollmentId, body.topicId);
    });
  });

  /** The student's own group: members, topic and the shared submission with its version history. */
  app.get('/tasks/:id/my-group', async (req) => {
    const { id } = req.params as { id: string };
    const { task, perms } = await taskForRequest(req, pool, id);
    if (!perms.studentEnrollmentId) throw forbidden();
    const group = await one(pool, `
      SELECT g.id, g.label, g.topic_id, t.title AS topic_title, t.description AS topic_description,
             sb.id AS submission_id, sb.status, sb.current_version_no, sb.extra_attempts, sb.first_submitted_at, sb.last_submitted_at,
             sb.is_late, sb.late_seconds, sb.returned_reason, sb.returned_at, sb.correction_due_at, sb.accepted_at
        FROM group_members gm JOIN ppt_groups g ON g.id = gm.group_id JOIN submissions sb ON sb.group_id = g.id
        LEFT JOIN ppt_topics t ON t.id = g.topic_id
       WHERE gm.task_id = $1 AND gm.enrollment_id = $2 AND gm.left_at IS NULL`, [id, perms.studentEnrollmentId]);
    if (!group) return { group: null };
    const [members, versions] = await Promise.all([
      many(pool, `SELECT e.roll_number, u.full_name, (e.id = $2) AS is_me FROM group_members gm JOIN enrollments e ON e.id = gm.enrollment_id
                   JOIN users u ON u.id = e.student_id WHERE gm.group_id = $1 AND gm.left_at IS NULL ORDER BY length(e.roll_number), e.roll_number`, [group.id, perms.studentEnrollmentId]),
      many(pool, `SELECT v.version_no, v.submitted_at, v.is_late, v.late_seconds, v.on_behalf, v.is_correction, v.note, v.uploaded_by_role,
                         u.full_name AS uploaded_by_name, f.id AS file_id, f.safe_name, f.size_bytes, f.sha256, f.detected_type
                    FROM submission_versions v JOIN users u ON u.id = v.uploaded_by JOIN files f ON f.id = v.file_id
                   WHERE v.submission_id = $1 ORDER BY v.version_no DESC`, [group.submission_id]),
    ]);
    const allowed = 1 + task.max_resubmissions + group.extra_attempts;
    return { group: { ...group, members, versions, uploadsAllowed: allowed, uploadsRemaining: Math.max(0, allowed - group.current_version_no) } };
  });
}
