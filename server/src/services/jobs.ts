import type { FastifyBaseLogger } from 'fastify';
import type { Deps } from '../app.js';
import { type Client, type Queryable, type Pool, dbNow, many, tx } from '../db/pool.js';
import { LAB_COLS, LAB_JOIN, OUTSTANDING, type WorkStatus, workStatus } from '../lib/status.js';
import { SYSTEM_ACTOR, audit } from './audit.js';
import { notify, teacherUserIdsFor } from './notifications.js';
import { type TaskRow, TASK_SELECT, publishTask } from './tasks.js';

/** Students whose work on a task is still outstanding, with their current status. */
export async function outstandingStudents(q: Queryable, task: TaskRow, now: Date) {
  const rows = await many(q, `
    SELECT e.id AS enrollment_id, e.student_id, sb.status AS submission_status, ce.status AS collection_status, ${LAB_COLS}
      FROM enrollments e
      LEFT JOIN group_members gm ON gm.task_id = $1 AND gm.enrollment_id = e.id AND gm.left_at IS NULL
      LEFT JOIN submissions sb ON sb.group_id = gm.group_id
      LEFT JOIN collection_entries ce ON ce.task_id = $1 AND ce.enrollment_id = e.id
      ${LAB_JOIN('$1', 'e.id')}
     WHERE e.class_id = $2 AND e.status = 'active'`, [task.id, task.class_id]);
  return rows
    .map((r) => ({ ...r, status: workStatus({ ...r, type: task.type, effective_deadline: task.effective_deadline, final_cutoff: task.final_cutoff }, now) as WorkStatus }))
    .filter((r) => OUTSTANDING.includes(r.status) && r.status !== 'awaiting_allocation');
}

const label = (t: TaskRow) => (t.type === 'ppt' ? 'presentation' : t.type === 'assignment' ? 'assignment' : t.type === 'lab' ? 'lab practical' : 'observation record');

export async function publishScheduledTasks(pool: Pool, log?: FastifyBaseLogger) {
  const due = await many<TaskRow>(pool, `${TASK_SELECT} WHERE t.status = 'draft' AND t.publish_at IS NOT NULL AND t.publish_at <= now()`);
  let published = 0;
  for (const task of due) {
    try {
      await tx(pool, async (c) => {
        const locked = await c.query(`SELECT status FROM tasks WHERE id = $1 FOR UPDATE`, [task.id]);
        if (locked.rows[0]?.status !== 'draft') return;
        await publishTask(c, SYSTEM_ACTOR, task);
        published++;
      });
    } catch (err) {
      log?.warn({ taskId: task.id, err: (err as Error).message }, 'scheduled publication failed');
      await notify(pool, await teacherUserIdsFor(pool, task.class_subject_id), {
        type: 'task_published', taskId: task.id, link: `/tasks/${task.id}`, dedupeKey: `schedule-failed:${task.id}:${new Date(task.publish_at!).toISOString()}`,
        title: `Scheduled publication failed: ${task.title}`, body: (err as Error).message,
      });
    }
  }
  return published;
}

export async function sendDeadlineNotices(pool: Pool) {
  const now = await dbNow(pool);
  const tasks = await many<TaskRow>(pool, `${TASK_SELECT}
     WHERE t.status = 'published' AND t.final_cutoff > now() - interval '1 minute'
       AND t.effective_deadline < now() + interval '24 hours'`);
  let sent = 0;
  for (const t of tasks) {
    const deadline = new Date(t.effective_deadline);
    const cutoff = new Date(t.final_cutoff);
    const outstanding = await outstandingStudents(pool, t, now);
    const users = outstanding.map((o) => o.student_id);
    if (!users.length) continue;
    if (now < deadline) {
      sent += await notify(pool, users, {
        type: 'deadline_upcoming', taskId: t.id, link: `/tasks/${t.id}`, dedupeKey: `deadline-24h:${t.id}:${deadline.toISOString()}`,
        title: `Due within 24 hours: ${t.title}`, body: `${t.subject_code} ${label(t)} is due ${deadline.toISOString()}.`,
      });
    } else if (now <= cutoff) {
      sent += await notify(pool, users, {
        type: 'submission_missing', taskId: t.id, link: `/tasks/${t.id}`, dedupeKey: `overdue:${t.id}:${deadline.toISOString()}`,
        title: `Overdue: ${t.title}`, body: `The deadline has passed. Late work is accepted until ${cutoff.toISOString()}${t.late_policy !== 'no_penalty' ? ' with a penalty' : ''}.`,
      });
      if (cutoff.getTime() - now.getTime() <= 12 * 3_600_000) {
        sent += await notify(pool, users, {
          type: 'cutoff_approaching', taskId: t.id, link: `/tasks/${t.id}`, dedupeKey: `cutoff-soon:${t.id}:${cutoff.toISOString()}`,
          title: `Final cutoff approaching: ${t.title}`, body: `No submissions will be accepted after ${cutoff.toISOString()}.`,
        });
      }
    }
  }
  return sent;
}

/**
 * After the final cutoff: records final non-submission, proposes zero marks where the task's
 * policy says so (never finalized automatically) and closes the task. Idempotent.
 */
export async function processCutoffs(pool: Pool) {
  const due = await many<{ id: string }>(pool, `SELECT id FROM tasks WHERE status = 'published' AND final_cutoff < now() AND cutoff_processed_at IS NULL`);
  let processed = 0;
  for (const { id } of due) {
    await tx(pool, async (c: Client) => {
      const task = (await c.query(`${TASK_SELECT} WHERE t.id = $1 FOR UPDATE OF t`, [id])).rows[0] as TaskRow | undefined;
      if (!task || task.status !== 'published' || task.cutoff_processed_at) return;
      const now = await dbNow(c);
      if (new Date(task.final_cutoff) >= now) return;
      const missing = (await outstandingStudents(c, task, now)).filter((o) => o.status === 'missing');
      if (task.type === 'ppt') {
        await c.query(`UPDATE submissions s SET status = 'missing', updated_at = now() FROM ppt_groups g
                        WHERE s.group_id = g.id AND s.task_id = $1 AND s.status = 'pending' AND g.status = 'active'`, [id]);
      }
      let zeros = 0;
      if (task.missing_policy === 'propose_zero') {
        for (const m of missing) {
          const r = await c.query(
            `INSERT INTO marks (task_id, enrollment_id, status, raw_score, penalty_percent, final_score, feedback, is_proposed_zero)
             VALUES ($1, $2, 'draft', 0, 0, 0, 'Proposed zero: no submission by the final cutoff', true)
             ON CONFLICT (task_id, enrollment_id) DO NOTHING RETURNING id`, [id, m.enrollment_id]);
          if (r.rowCount) {
            zeros++;
            await c.query(`INSERT INTO mark_revisions (mark_id, action, new_status, new_raw_score, new_final_score, actor_role, reason)
                           VALUES ($1, 'propose_zero', 'draft', 0, 0, 'system', 'No submission by the final cutoff')`, [r.rows[0].id]);
          }
        }
      }
      await c.query(`UPDATE tasks SET status = 'closed', cutoff_processed_at = now(), updated_at = now() WHERE id = $1`, [id]);
      await audit(c, SYSTEM_ACTOR, {
        action: 'task.cutoff_processed', entityType: 'task', entityId: id, classId: task.class_id, taskId: id,
        summary: `Final cutoff passed: ${missing.length} final non-submission(s) recorded${zeros ? `, ${zeros} zero mark(s) proposed for teacher review` : ''}; task closed`,
        after: { missing: missing.length, proposedZeros: zeros },
      });
      const cutoffIso = new Date(task.final_cutoff).toISOString();
      await notify(c, missing.map((m) => m.student_id), {
        type: 'final_non_submission', taskId: id, link: `/tasks/${id}`, dedupeKey: `final-missing:${id}:${cutoffIso}`,
        title: `Not submitted: ${task.title}`, body: `The final cutoff has passed and no ${label(task)} was recorded for you.`,
      });
      await notify(c, await teacherUserIdsFor(c, task.class_subject_id), {
        type: 'final_non_submission', taskId: id, link: `/tasks/${id}`, dedupeKey: `final-missing-summary:${id}:${cutoffIso}`,
        title: `Cutoff passed: ${task.title}`, body: `${missing.length} student(s) did not submit.${zeros ? ` ${zeros} proposed zero mark(s) await your review.` : ''}`,
      });
      processed++;
    });
  }
  return processed;
}

export async function runJobsOnce(deps: Pick<Deps, 'pool'>, log?: FastifyBaseLogger) {
  const published = await publishScheduledTasks(deps.pool, log);
  const notices = await sendDeadlineNotices(deps.pool);
  const closed = await processCutoffs(deps.pool);
  return { published, notices, closed };
}

/**
 * In-process scheduler. A PostgreSQL advisory lock ensures only one app instance runs the jobs
 * at a time; every job is idempotent, so a crash or overlapping run is harmless.
 */
export function startJobRunner(deps: Deps, log: FastifyBaseLogger): () => void {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    const client = await deps.pool.connect().catch(() => null);
    if (!client) { running = false; return; }
    try {
      const { rows } = await client.query('SELECT pg_try_advisory_lock(7400002) AS ok');
      if (!rows[0].ok) return;
      try {
        const r = await runJobsOnce(deps, log);
        if (r.published || r.notices || r.closed) log.info(r, 'background jobs ran');
      } finally {
        await client.query('SELECT pg_advisory_unlock(7400002)');
      }
    } catch (err) {
      log.error({ err }, 'background job run failed');
    } finally {
      client.release();
      running = false;
    }
  };
  const first = setTimeout(tick, 5_000);
  const timer = setInterval(tick, deps.config.JOB_INTERVAL_SECONDS * 1000);
  return () => { clearTimeout(first); clearInterval(timer); };
}
