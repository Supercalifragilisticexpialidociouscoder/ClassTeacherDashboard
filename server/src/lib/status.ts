import { deadlinePhase } from './deadlines.js';

/**
 * Display status distinguishing the cases reports must never conflate:
 *  pending      – not yet submitted, deadline not passed
 *  overdue      – deadline passed, late window still open, nothing submitted
 *  missing      – final cutoff passed with nothing submitted (final non-submission)
 *  submitted / late / returned – digital submission states (presentations and lab practicals)
 *  approved     – lab practical approved by the teacher
 *  collected / verified / correction_required – physical states (collected ≠ graded)
 *  awaiting_allocation – PPT topic/group not yet published
 */
export type WorkStatus =
  | 'awaiting_allocation' | 'pending' | 'overdue' | 'missing'
  | 'submitted' | 'late' | 'returned' | 'approved'
  | 'collected' | 'verified' | 'correction_required';

export type TaskType = 'ppt' | 'assignment' | 'record' | 'lab';
export const TASK_TYPES: TaskType[] = ['ppt', 'assignment', 'record', 'lab'];
export const isPhysical = (type: string) => type === 'assignment' || type === 'record';

interface Deadlines { effective_deadline: Date; final_cutoff: Date }

export function pptStatus(t: Deadlines, submissionStatus: string | null, now: Date): WorkStatus {
  if (!submissionStatus) return 'awaiting_allocation';
  switch (submissionStatus) {
    case 'submitted': return 'submitted';
    case 'submitted_late': return 'late';
    case 'returned': return 'returned';
    case 'missing': return 'missing';
    default: return unsubmitted(t, now);
  }
}

export function physicalStatus(t: Deadlines, collectionStatus: string | null, now: Date): WorkStatus {
  switch (collectionStatus) {
    case 'collected': return 'collected';
    case 'verified': return 'verified';
    case 'correction_required': return 'correction_required';
    default: return unsubmitted(t, now);
  }
}

/** Lab practicals: not started and in-progress work count as not submitted. */
export function labStatus(t: Deadlines, status: string | null, isLate: boolean, now: Date): WorkStatus {
  switch (status) {
    case 'submitted': return isLate ? 'late' : 'submitted';
    case 'approved': return 'approved';
    case 'returned': return 'returned';
    default: return unsubmitted(t, now);
  }
}

function unsubmitted(t: Deadlines, now: Date): WorkStatus {
  const phase = deadlinePhase(t, now);
  return phase === 'open' ? 'pending' : phase === 'late_window' ? 'overdue' : 'missing';
}

/**
 * A work row joined from tasks, submissions (sb), collection_entries (ce) and lab_work (lw) with the
 * column aliases used throughout: submission_status, collection_status, lab_status, ...
 */
export interface WorkRow extends Deadlines {
  type: string;
  submission_status?: string | null;
  submission_late?: boolean | null;
  submission_late_seconds?: number | null;
  last_submitted_at?: Date | null;
  collection_status?: string | null;
  collection_late?: boolean | null;
  collection_late_seconds?: number | null;
  collected_at?: Date | null;
  lab_status?: string | null;
  lab_late?: boolean | null;
  lab_late_seconds?: number | null;
  lab_submitted_at?: Date | null;
}

export function workStatus(r: WorkRow, now: Date): WorkStatus {
  if (r.type === 'ppt') return pptStatus(r, r.submission_status ?? null, now);
  if (r.type === 'lab') return labStatus(r, r.lab_status ?? null, !!r.lab_late, now);
  return physicalStatus(r, r.collection_status ?? null, now);
}

export function isLateRow(r: WorkRow): boolean {
  if (r.type === 'ppt') return !!r.submission_late;
  if (r.type === 'lab') return !!r.lab_late && !!r.lab_status && r.lab_status !== 'in_progress';
  return !!r.collection_late;
}

export function lateSecondsOf(r: WorkRow): number {
  return Number((r.type === 'ppt' ? r.submission_late_seconds : r.type === 'lab' ? r.lab_late_seconds : r.collection_late_seconds) ?? 0);
}

/** When the work was received: uploaded, submitted or collected. */
export function receivedAt(r: WorkRow): Date | null {
  return (r.type === 'ppt' ? r.last_submitted_at : r.type === 'lab' ? r.lab_submitted_at : r.collected_at) ?? null;
}

/** Work has been received (it may still need checking or grading). */
export const COMPLETED: WorkStatus[] = ['submitted', 'late', 'collected', 'verified', 'approved'];
export const OUTSTANDING: WorkStatus[] = ['pending', 'overdue', 'missing', 'returned', 'correction_required', 'awaiting_allocation'];

/** SQL fragments for joining a student's lab work next to submissions and collection entries. */
export const LAB_JOIN = (taskExpr: string, enrollmentExpr: string) =>
  `LEFT JOIN lab_work lw ON lw.task_id = ${taskExpr} AND lw.enrollment_id = ${enrollmentExpr}`;
export const LAB_COLS = `lw.status AS lab_status, lw.is_late AS lab_late, lw.late_seconds AS lab_late_seconds, lw.last_submitted_at AS lab_submitted_at`;
