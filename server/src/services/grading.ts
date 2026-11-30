import { type Client, type Queryable, many, one } from '../db/pool.js';
import { conflict } from '../lib/errors.js';
import { applyPenalty, penaltyForLateSeconds } from '../lib/deadlines.js';
import { LAB_COLS, LAB_JOIN, lateSecondsOf } from '../lib/status.js';
import { type Actor, audit } from './audit.js';
import type { TaskRow } from './tasks.js';

/** Roster with each student's work state, lateness and mark, for the grading table. */
export async function gradingRows(q: Queryable, task: TaskRow) {
  return many(q, `
    SELECT e.id AS enrollment_id, e.roll_number, u.full_name AS student_name, u.id AS student_id, e.status AS enrollment_status,
           $3::task_type AS type, $4::timestamptz AS effective_deadline, $5::timestamptz AS final_cutoff,
           g.label AS group_label, sb.status AS submission_status, sb.late_seconds AS submission_late_seconds, sb.accepted_at,
           ce.status AS collection_status, ce.late_seconds AS collection_late_seconds,
           ${LAB_COLS}, lw.id AS lab_work_id,
           m.id AS mark_id, m.status AS mark_status, m.raw_score, m.penalty_percent, m.final_score, m.feedback, m.is_proposed_zero,
           m.entered_at, eu.full_name AS entered_by_name, m.reviewed_at, ru.full_name AS reviewed_by_name,
           m.finalized_at, fu.full_name AS finalized_by_name, m.version AS mark_version
      FROM enrollments e
      JOIN users u ON u.id = e.student_id
      LEFT JOIN group_members gm ON gm.task_id = $1 AND gm.enrollment_id = e.id AND gm.left_at IS NULL
      LEFT JOIN ppt_groups g ON g.id = gm.group_id
      LEFT JOIN submissions sb ON sb.group_id = g.id
      LEFT JOIN collection_entries ce ON ce.task_id = $1 AND ce.enrollment_id = e.id
      ${LAB_JOIN('$1', 'e.id')}
      LEFT JOIN marks m ON m.task_id = $1 AND m.enrollment_id = e.id
      LEFT JOIN users eu ON eu.id = m.entered_by
      LEFT JOIN users ru ON ru.id = m.reviewed_by
      LEFT JOIN users fu ON fu.id = m.finalized_by
     WHERE e.class_id = $2 AND (e.status = 'active' OR m.id IS NOT NULL)
     ORDER BY length(e.roll_number), e.roll_number`, [task.id, task.class_id, task.type, task.effective_deadline, task.final_cutoff]);
}

/**
 * Non-zero marks require received work: a PPT upload, a collected assignment, a record the CR
 * has checked, or a lab practical the student has submitted. This keeps missing work out of
 * the teacher's accepted-review queue.
 */
export function gradable(task: Pick<TaskRow, 'type'>, r: any): boolean {
  if (task.type === 'ppt') return ['submitted', 'submitted_late', 'returned'].includes(r.submission_status);
  if (task.type === 'assignment') return ['collected', 'verified'].includes(r.collection_status);
  if (task.type === 'lab') return ['submitted', 'approved', 'returned'].includes(r.lab_status);
  return r.collection_status === 'verified';
}

export const notReceivedText = (type: TaskRow['type']) =>
  type === 'ppt' ? 'submitted' : type === 'record' ? 'collected and checked by the CR' : type === 'lab' ? 'submitted' : 'collected';

export function latePenalty(task: TaskRow, r: any): number {
  return penaltyForLateSeconds(task, lateSecondsOf({ ...r, type: task.type }));
}

export async function revision(c: Client, markId: string, action: string, prev: any, next: any, actor: { userId: string | null; role: string }, reason: string | null) {
  await c.query(
    `INSERT INTO mark_revisions (mark_id, action, prev_status, new_status, prev_raw_score, new_raw_score, prev_final_score, new_final_score,
                                 prev_feedback, new_feedback, actor_id, actor_role, reason)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [markId, action, prev?.status ?? null, next.status, prev?.raw_score ?? null, next.raw_score ?? null, prev?.final_score ?? null,
     next.final_score ?? null, prev?.feedback ?? null, next.feedback ?? null, actor.userId, actor.role, reason],
  );
}

/**
 * Saves a draft mark for one student (the caller has already validated the score). Re-saving an
 * unchanged mark is a no-op so its review state is kept. Returns whether anything changed.
 */
export async function saveDraftMark(c: Client, task: TaskRow, r: any, rawScore: number | null, feedback: string, actor: Actor): Promise<boolean> {
  const prev = r.mark_id ? await one(c, 'SELECT * FROM marks WHERE id = $1 FOR UPDATE', [r.mark_id]) : null;
  if (prev?.status === 'finalized') throw conflict('A mark was finalized concurrently; reload and try again');
  if (prev && (prev.raw_score === null ? rawScore === null : Number(prev.raw_score) === rawScore) && prev.feedback === feedback) return false;
  const penalty = rawScore === null ? 0 : latePenalty(task, r);
  const final = rawScore === null ? null : applyPenalty(rawScore, penalty);
  const next = { status: 'draft', raw_score: rawScore, final_score: final, feedback };
  const m = await one(c, `
    INSERT INTO marks (task_id, enrollment_id, status, raw_score, penalty_percent, final_score, feedback, entered_by, entered_at, is_proposed_zero)
    VALUES ($1, $2, 'draft', $3, $4, $5, $6, $7, now(), false)
    ON CONFLICT (task_id, enrollment_id) DO UPDATE SET status = 'draft', raw_score = EXCLUDED.raw_score, penalty_percent = EXCLUDED.penalty_percent,
      final_score = EXCLUDED.final_score, feedback = EXCLUDED.feedback, entered_by = EXCLUDED.entered_by, entered_at = now(),
      reviewed_by = NULL, reviewed_at = NULL, is_proposed_zero = false, updated_at = now(), version = marks.version + 1
    RETURNING id`, [task.id, r.enrollment_id, rawScore, penalty, final, feedback, actor.userId]);
  await revision(c, m.id, prev ? 'update' : 'enter', prev, next, actor, null);
  await audit(c, actor, {
    action: prev ? 'marks.updated' : 'marks.entered', entityType: 'mark', entityId: m.id, classId: task.class_id, taskId: task.id,
    summary: `${r.roll_number}: ${rawScore === null ? 'cleared' : `${rawScore}/${task.max_marks}${penalty ? ` − ${penalty}% late penalty = ${final}` : ''}`} (draft)`,
    before: prev ? { status: prev.status, raw_score: prev.raw_score, final_score: prev.final_score } : undefined,
    after: { status: 'draft', raw_score: rawScore, final_score: final, penalty_percent: penalty },
  });
  return true;
}
