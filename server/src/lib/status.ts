import { deadlinePhase } from './deadlines.js';

/**
 * Display status distinguishing the cases reports must never conflate:
 *  pending      – not yet submitted, deadline not passed
 *  overdue      – deadline passed, late window still open, nothing submitted
 *  missing      – final cutoff passed with nothing submitted (final non-submission)
 *  submitted / late / returned – digital submission states
 *  collected / verified / correction_required – physical states (collected ≠ graded)
 *  awaiting_allocation – PPT topic/group not yet published
 */
export type WorkStatus =
  | 'awaiting_allocation' | 'pending' | 'overdue' | 'missing'
  | 'submitted' | 'late' | 'returned'
  | 'collected' | 'verified' | 'correction_required';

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

function unsubmitted(t: Deadlines, now: Date): WorkStatus {
  const phase = deadlinePhase(t, now);
  return phase === 'open' ? 'pending' : phase === 'late_window' ? 'overdue' : 'missing';
}

export const OUTSTANDING: WorkStatus[] = ['pending', 'overdue', 'missing', 'returned', 'correction_required', 'awaiting_allocation'];
