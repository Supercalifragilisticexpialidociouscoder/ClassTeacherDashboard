import { type Client, type Queryable, many, one } from '../db/pool.js';
import { badRequest, conflict } from '../lib/errors.js';
import { type Actor, audit } from './audit.js';
import type { TaskRow } from './tasks.js';

/** Screenshots allowed per step (as in LabTrack). */
export const MAX_SHOTS_PER_STEP = 3;

export interface LabWorkRow {
  id: string;
  task_id: string;
  enrollment_id: string;
  status: 'in_progress' | 'submitted' | 'approved' | 'returned';
  attempt: number;
  started_at: Date;
  first_submitted_at: Date | null;
  last_submitted_at: Date | null;
  is_late: boolean;
  late_seconds: number;
  remarks: string;
  reviewed_by: string | null;
  reviewed_at: Date | null;
  updated_at: Date;
}

export async function listLabSteps(q: Queryable, taskId: string) {
  return many(q, `SELECT id, title, instructions, expected_output, sort_order FROM lab_steps
                   WHERE task_id = $1 AND is_active ORDER BY sort_order, created_at`, [taskId]);
}

export interface StepInput {
  id?: string;
  title: string;
  instructions: string;
  expectedOutput: string;
}

/**
 * Replaces the step list. Steps can be added and edited at any time before the task closes; once
 * published, a step a student has already ticked or attached a screenshot to cannot be removed.
 */
export async function replaceLabSteps(c: Client, actor: Actor, task: TaskRow, steps: StepInput[]) {
  if (task.type !== 'lab') throw badRequest('Steps apply to lab practicals only');
  if (task.status === 'cancelled' || task.status === 'closed') throw conflict('Steps cannot change on a closed or cancelled practical');
  const existing = await many(c, 'SELECT id, title, is_active FROM lab_steps WHERE task_id = $1 FOR UPDATE', [task.id]);
  const keep = new Set(steps.map((s) => s.id).filter(Boolean));
  for (const s of steps) if (s.id && !existing.some((e) => e.id === s.id)) throw badRequest('Unknown step id');
  const removed = existing.filter((e) => e.is_active && !keep.has(e.id));
  if (removed.length) {
    const used = await many(c, `
      SELECT DISTINCT s.title FROM lab_steps s
       WHERE s.id = ANY($1) AND (EXISTS (SELECT 1 FROM lab_step_entries se WHERE se.step_id = s.id AND se.done)
                                 OR EXISTS (SELECT 1 FROM lab_evidence ev WHERE ev.step_id = s.id AND ev.removed_at IS NULL))`, [removed.map((r) => r.id)]);
    if (used.length) throw conflict(`Students have already worked on these steps, so they can’t be removed: ${used.map((u) => u.title).join(', ')}`);
    await c.query('UPDATE lab_steps SET is_active = false WHERE id = ANY($1)', [removed.map((r) => r.id)]);
  }
  for (const [i, s] of steps.entries()) {
    if (s.id) {
      await c.query('UPDATE lab_steps SET title = $2, instructions = $3, expected_output = $4, sort_order = $5, is_active = true WHERE id = $1',
        [s.id, s.title.trim(), s.instructions, s.expectedOutput, i]);
    } else {
      await c.query('INSERT INTO lab_steps (task_id, title, instructions, expected_output, sort_order) VALUES ($1, $2, $3, $4, $5)',
        [task.id, s.title.trim(), s.instructions, s.expectedOutput, i]);
    }
  }
  await audit(c, actor, {
    action: 'lab.steps_updated', entityType: 'task', entityId: task.id, classId: task.class_id, taskId: task.id,
    summary: `Set ${steps.length} step(s) on "${task.title}"${removed.length ? `, removed ${removed.length}` : ''}`,
    after: { steps: steps.map((s) => s.title) },
  });
}

/**
 * Steps with the student's ticks, teacher verification and screenshots, plus the attempt history.
 * Contains no marks: it is shown to the student as well as to teachers.
 */
export async function labWorkView(q: Queryable, taskId: string, work: LabWorkRow | null) {
  const steps = await listLabSteps(q, taskId);
  // Sequential on purpose: `q` may be a single transaction client, which can't run queries concurrently.
  const entries = work ? await many(q, 'SELECT step_id, done, done_at, verified, verified_at FROM lab_step_entries WHERE lab_work_id = $1', [work.id]) : [];
  const evidence = work ? await many(q, `SELECT ev.id, ev.step_id, ev.added_at, f.size_bytes, f.safe_name FROM lab_evidence ev JOIN files f ON f.id = ev.file_id
                                          WHERE ev.lab_work_id = $1 AND ev.removed_at IS NULL ORDER BY ev.added_at`, [work.id]) : [];
  const history = work ? await many(q, `SELECT a.attempt, a.submitted_at, a.is_late, a.decision, a.remarks, a.reviewed_at, u.full_name AS reviewed_by_name
                                          FROM lab_attempts a LEFT JOIN users u ON u.id = a.reviewed_by WHERE a.lab_work_id = $1 ORDER BY a.attempt DESC`, [work.id]) : [];
  const entry = new Map(entries.map((e) => [e.step_id, e]));
  const view = steps.map((s) => {
    const e = entry.get(s.id);
    const shots = evidence.filter((x) => x.step_id === s.id).map(({ step_id, ...x }) => x);
    return { ...s, done: !!e?.done, verified: !!e?.verified, evidence: shots, complete: !!e?.done && shots.length > 0 };
  });
  return {
    work: work && {
      id: work.id, status: work.status, attempt: work.attempt, startedAt: work.started_at, lastSubmittedAt: work.last_submitted_at,
      firstSubmittedAt: work.first_submitted_at, isLate: work.is_late, lateSeconds: work.late_seconds, remarks: work.remarks, reviewedAt: work.reviewed_at,
    },
    steps: view,
    progress: { total: view.length, complete: view.filter((s) => s.complete).length, ticked: view.filter((s) => s.done).length, screenshots: evidence.length, verified: view.filter((s) => s.verified).length },
    history,
    maxShotsPerStep: MAX_SHOTS_PER_STEP,
  };
}

export async function lockLabWork(c: Client, taskId: string, enrollmentId: string): Promise<LabWorkRow | null> {
  return one<LabWorkRow>(c, 'SELECT * FROM lab_work WHERE task_id = $1 AND enrollment_id = $2 FOR UPDATE', [taskId, enrollmentId]);
}

/** Creates the student's work record on first use (idempotent) and returns it locked. */
export async function startLabWork(c: Client, taskId: string, enrollmentId: string): Promise<LabWorkRow> {
  await c.query('INSERT INTO lab_work (task_id, enrollment_id) VALUES ($1, $2) ON CONFLICT (task_id, enrollment_id) DO NOTHING', [taskId, enrollmentId]);
  return (await lockLabWork(c, taskId, enrollmentId))!;
}

/**
 * Whether the student may change their work now. New work follows the task's deadlines (nothing is
 * accepted after the final cutoff); work the teacher returned for corrections stays open until it
 * is resubmitted, unless the practical is cancelled. Submitted and approved work is locked.
 */
export function labEditBlock(task: Pick<TaskRow, 'status' | 'final_cutoff'>, work: Pick<LabWorkRow, 'status'> | null, now: Date): string | null {
  if (task.status === 'cancelled') return 'This practical was cancelled';
  if (task.status === 'draft') return 'This practical is not open yet';
  const status = work?.status ?? 'in_progress';
  if (status === 'submitted') return 'Your work is submitted and locked until your teacher reviews it';
  if (status === 'approved') return 'Your teacher has approved this practical; it is closed';
  if (status === 'returned') return null;
  if (task.status !== 'published' || now > new Date(task.final_cutoff)) return 'The final cutoff has passed; this practical is closed';
  return null;
}
