/**
 * Deadline semantics, used by every endpoint that accepts work:
 *  - A submission at or before the effective deadline is ON TIME (the deadline instant is inclusive).
 *  - After the deadline and at or before the final cutoff it is LATE and accepted, with the task's penalty.
 *  - After the final cutoff it is REJECTED.
 * Times are compared at millisecond precision using the database clock, never the client's.
 */
export type LatePolicy = 'no_penalty' | 'flat_percent' | 'percent_per_day';

export interface DeadlinePolicy {
  effective_deadline: Date;
  final_cutoff: Date;
  late_policy: LatePolicy;
  late_penalty_percent: number;
  late_penalty_cap_percent: number;
}

export interface Timing {
  accepted: boolean;
  late: boolean;
  lateSeconds: number;
  daysLate: number;
  penaltyPercent: number;
}

const DAY_MS = 86_400_000;

export function evaluateTiming(p: DeadlinePolicy, at: Date): Timing {
  const t = at.getTime();
  const deadline = new Date(p.effective_deadline).getTime();
  const cutoff = new Date(p.final_cutoff).getTime();
  if (t > cutoff) return { accepted: false, late: true, lateSeconds: Math.ceil((t - deadline) / 1000), daysLate: Math.ceil((t - deadline) / DAY_MS), penaltyPercent: 0 };
  if (t <= deadline) return { accepted: true, late: false, lateSeconds: 0, daysLate: 0, penaltyPercent: 0 };
  const lateMs = t - deadline;
  const daysLate = Math.ceil(lateMs / DAY_MS);
  return { accepted: true, late: true, lateSeconds: Math.ceil(lateMs / 1000), daysLate, penaltyPercent: penaltyFor(p, daysLate) };
}

export function penaltyFor(p: Pick<DeadlinePolicy, 'late_policy' | 'late_penalty_percent' | 'late_penalty_cap_percent'>, daysLate: number): number {
  if (daysLate <= 0) return 0;
  switch (p.late_policy) {
    case 'no_penalty':
      return 0;
    case 'flat_percent':
      return Math.min(Number(p.late_penalty_percent), 100);
    case 'percent_per_day':
      return Math.min(Number(p.late_penalty_percent) * daysLate, Number(p.late_penalty_cap_percent), 100);
  }
}

export function penaltyForLateSeconds(p: Pick<DeadlinePolicy, 'late_policy' | 'late_penalty_percent' | 'late_penalty_cap_percent'>, lateSeconds: number): number {
  return penaltyFor(p, lateSeconds > 0 ? Math.ceil((lateSeconds * 1000) / DAY_MS) : 0);
}

export function applyPenalty(raw: number, penaltyPercent: number): number {
  return Math.round(raw * (100 - penaltyPercent)) / 100;
}

/** Phase of a task relative to "now", for status display and reports. */
export function deadlinePhase(p: Pick<DeadlinePolicy, 'effective_deadline' | 'final_cutoff'>, now: Date): 'open' | 'late_window' | 'closed' {
  const t = now.getTime();
  if (t <= new Date(p.effective_deadline).getTime()) return 'open';
  if (t <= new Date(p.final_cutoff).getTime()) return 'late_window';
  return 'closed';
}
