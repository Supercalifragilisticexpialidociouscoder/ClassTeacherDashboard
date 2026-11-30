import { type Queryable, many } from '../db/pool.js';
import { LAB_COLS, LAB_JOIN, workStatus } from '../lib/status.js';

/**
 * One row per (student enrollment, task) with the student's own work state. Marks are never
 * included: they are visible to teachers only.
 */
export async function studentWork(q: Queryable, enrollmentIds: string[], now: Date, taskIds?: string[]) {
  if (!enrollmentIds.length) return [];
  const rows = await many(
    q,
    `SELECT t.id AS task_id, e.id AS enrollment_id, t.type, t.effective_deadline, t.final_cutoff,
            g.id AS group_id, g.label AS group_label, tp.title AS topic_title, tp.id AS topic_id,
            sb.id AS submission_id, sb.status AS submission_status, sb.last_submitted_at, sb.is_late AS submission_late,
            sb.current_version_no, sb.returned_reason, sb.correction_due_at, sb.accepted_at,
            ce.status AS collection_status, ce.collected_at, ce.is_late AS collection_late, ce.correction_reason, ce.checked_at,
            ${LAB_COLS}, lw.id AS lab_work_id, lw.attempt AS lab_attempt, lw.remarks AS lab_remarks, lw.reviewed_at AS lab_reviewed_at,
            CASE WHEN t.type = 'lab' THEN (SELECT count(*) FROM lab_steps s WHERE s.task_id = t.id AND s.is_active)::int END AS lab_steps_total,
            CASE WHEN lw.id IS NOT NULL THEN (
              SELECT count(*) FROM lab_step_entries se JOIN lab_steps s ON s.id = se.step_id AND s.is_active
               WHERE se.lab_work_id = lw.id AND se.done
                 AND EXISTS (SELECT 1 FROM lab_evidence ev WHERE ev.lab_work_id = lw.id AND ev.step_id = se.step_id AND ev.removed_at IS NULL))::int END AS lab_steps_complete
       FROM tasks t
       JOIN class_subjects cs ON cs.id = t.class_subject_id
       JOIN enrollments e ON e.class_id = cs.class_id AND e.id = ANY($1::uuid[])
       LEFT JOIN group_members gm ON gm.task_id = t.id AND gm.enrollment_id = e.id AND gm.left_at IS NULL
       LEFT JOIN ppt_groups g ON g.id = gm.group_id
       LEFT JOIN ppt_topics tp ON tp.id = g.topic_id
       LEFT JOIN submissions sb ON sb.group_id = g.id
       LEFT JOIN collection_entries ce ON ce.task_id = t.id AND ce.enrollment_id = e.id
       ${LAB_JOIN('t.id', 'e.id')}
      WHERE t.published_at IS NOT NULL AND t.status <> 'draft' AND ($2::uuid[] IS NULL OR t.id = ANY($2::uuid[]))`,
    [enrollmentIds, taskIds ?? null],
  );
  return rows.map((r) => ({
    taskId: r.task_id,
    enrollmentId: r.enrollment_id,
    status: workStatus(r, now),
    group: r.group_id ? { id: r.group_id, label: r.group_label } : null,
    topic: r.topic_id ? { id: r.topic_id, title: r.topic_title } : null,
    submission: r.submission_id
      ? { id: r.submission_id, status: r.submission_status, lastSubmittedAt: r.last_submitted_at, isLate: r.submission_late, versions: r.current_version_no, returnedReason: r.returned_reason, correctionDueAt: r.correction_due_at, acceptedAt: r.accepted_at }
      : null,
    collection: r.collection_status
      ? { status: r.collection_status, collectedAt: r.collected_at, isLate: r.collection_late, correctionReason: r.correction_reason, checkedAt: r.checked_at }
      : null,
    lab: r.type === 'lab'
      ? {
          status: r.lab_status ?? 'not_started', attempt: r.lab_attempt ?? 0, submittedAt: r.lab_submitted_at ?? null, isLate: !!r.lab_late,
          remarks: r.lab_remarks ?? '', reviewedAt: r.lab_reviewed_at ?? null, stepsTotal: r.lab_steps_total ?? 0, stepsComplete: r.lab_steps_complete ?? 0,
        }
      : null,
  }));
}
