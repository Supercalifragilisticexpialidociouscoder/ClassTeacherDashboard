import type { Queryable } from '../db/pool.js';

export interface NotificationInput {
  type:
    | 'task_published' | 'topic_allocated' | 'allocation_changed' | 'deadline_upcoming' | 'submission_missing'
    | 'deadline_extended' | 'collected' | 'submission_received' | 'submission_returned' | 'submission_accepted'
    | 'cutoff_approaching' | 'final_non_submission' | 'reminder' | 'collection_summary' | 'task_cancelled'
    | 'lab_submitted' | 'lab_approved' | 'lab_returned';
  title: string;
  body?: string;
  link?: string;
  taskId?: string | null;
  /**
   * Identifies the logical event. (user, dedupeKey) is unique, so retried requests and repeated
   * job runs never create duplicate notifications.
   */
  dedupeKey: string;
}

export async function notify(q: Queryable, userIds: string[], n: NotificationInput): Promise<number> {
  const ids = [...new Set(userIds)];
  if (!ids.length) return 0;
  const r = await q.query(
    `INSERT INTO notifications (user_id, type, title, body, link, task_id, dedupe_key)
     SELECT u, $2, $3, $4, $5, $6, $7 FROM unnest($1::uuid[]) AS u
     ON CONFLICT (user_id, dedupe_key) DO NOTHING`,
    [ids, n.type, n.title, n.body ?? '', n.link ?? null, n.taskId ?? null, n.dedupeKey],
  );
  return r.rowCount ?? 0;
}

export async function studentUserIdsOfClass(q: Queryable, classId: string): Promise<string[]> {
  const r = await q.query(`SELECT student_id FROM enrollments WHERE class_id = $1 AND status = 'active'`, [classId]);
  return r.rows.map((x) => x.student_id);
}

export async function crUserIdsFor(q: Queryable, classId: string, classSubjectId: string): Promise<string[]> {
  const r = await q.query(
    `SELECT DISTINCT a.user_id FROM cr_assignments a JOIN user_roles ur ON ur.user_id = a.user_id AND ur.role = 'cr'
      WHERE a.class_id = $1 AND (a.class_subject_id IS NULL OR a.class_subject_id = $2)`,
    [classId, classSubjectId],
  );
  return r.rows.map((x) => x.user_id);
}

export async function teacherUserIdsFor(q: Queryable, classSubjectId: string): Promise<string[]> {
  const r = await q.query(
    `SELECT t.teacher_id FROM class_subject_teachers t JOIN user_roles ur ON ur.user_id = t.teacher_id AND ur.role = 'subject_teacher'
      WHERE t.class_subject_id = $1`,
    [classSubjectId],
  );
  return r.rows.map((x) => x.teacher_id);
}
