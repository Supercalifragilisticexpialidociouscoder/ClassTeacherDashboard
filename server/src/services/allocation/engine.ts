import { createHash } from 'node:crypto';
import { type Rng, seededRng, shuffle } from '../../lib/rng.js';

/**
 * Pure PPT allocation engine. No I/O: given the eligible roster, topics, configuration and a seed,
 * it produces a reproducible allocation. Individual mode is modelled as one group per student.
 */

export interface RosterEntry {
  enrollmentId: string;
  rollNumber: string;
}

export interface TopicInput {
  id: string;
  title: string;
  capacity: number | null;
}

export type RemainderPolicy = 'distribute' | 'separate_group' | 'teacher_manual';
export type BalancePolicy = 'even' | 'random';

export interface AllocationConfig {
  mode: 'individual' | 'group';
  groupMin?: number | null;
  groupMax?: number | null;
  groupTarget?: number | null;
  remainderPolicy: RemainderPolicy;
  balancePolicy: BalancePolicy;
  /** false for student-choice / hybrid modes: groups are formed, topics are chosen later. */
  assignTopics: boolean;
}

export interface DraftGroup {
  key: string;
  label: string;
  topicId: string | null;
  members: string[];
}

export interface SizeException {
  groupKey: string;
  label: string;
  size: number;
  reason: string;
}

export interface DraftPayload {
  groups: DraftGroup[];
  unassigned: string[];
}

export interface AllocationResult extends DraftPayload {
  unusedTopicIds: string[];
  topicCounts: Record<string, number>;
  exceptions: SizeException[];
  warnings: string[];
}

export class AllocationError extends Error {
  constructor(message: string, public details?: unknown) {
    super(message);
  }
}

export function rosterFingerprint(roster: RosterEntry[]): string {
  const ids = roster.map((r) => r.enrollmentId).sort();
  return createHash('sha256').update(ids.join(',')).digest('hex');
}

// ---------------------------------------------------------------------------
// Group sizing
// ---------------------------------------------------------------------------

export interface SizePlan {
  sizes: number[];
  unassignedCount: number;
}

function describeSizes(sizes: number[]): string {
  if (!sizes.length) return 'no groups';
  const counts = new Map<number, number>();
  for (const s of sizes) counts.set(s, (counts.get(s) ?? 0) + 1);
  return [...counts.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([size, n]) => `${n} group${n === 1 ? '' : 's'} of ${size}`)
    .join(', ');
}

function groupBounds(cfg: AllocationConfig) {
  const min = cfg.groupMin ?? 1;
  const max = cfg.groupMax ?? min;
  const target = cfg.groupTarget ?? max;
  if (!(min >= 1 && max >= min && target >= min && target <= max)) {
    throw new AllocationError('Invalid group size configuration: require 1 ≤ min ≤ target ≤ max');
  }
  return { min, max, target };
}

export function planGroupSizes(n: number, cfg: AllocationConfig): SizePlan {
  if (cfg.mode === 'individual') return { sizes: Array(n).fill(1), unassignedCount: 0 };
  if (n === 0) return { sizes: [], unassignedCount: 0 };
  const { min, max, target } = groupBounds(cfg);

  switch (cfg.remainderPolicy) {
    case 'distribute': {
      // Choose a group count whose balanced sizes (floor/ceil of n/g) all lie within [min, max],
      // preferring an average closest to the target size.
      let best: number | null = null;
      for (let g = Math.ceil(n / max); g <= Math.floor(n / min); g++) {
        if (g <= 0) continue;
        const lo = Math.floor(n / g);
        const hi = Math.ceil(n / g);
        if (lo < min || hi > max) continue;
        if (best === null || Math.abs(n / g - target) < Math.abs(n / best - target)) best = g;
      }
      if (best === null) {
        throw new AllocationError(
          `${n} students cannot be split into balanced groups of ${min}–${max}. Widen the size range or use the "teacher_manual" policy.`,
        );
      }
      const base = Math.floor(n / best);
      const extra = n % best;
      return { sizes: Array.from({ length: best }, (_, i) => base + (i < extra ? 1 : 0)), unassignedCount: 0 };
    }
    case 'separate_group': {
      const full = Math.floor(n / target);
      const rem = n % target;
      if (rem === 0) return { sizes: Array(full).fill(target), unassignedCount: 0 };
      if (rem < min) {
        throw new AllocationError(
          `${n} students in groups of ${target} leaves ${rem} student${rem === 1 ? '' : 's'}, below the minimum group size of ${min}. Choose "distribute" or "teacher_manual".`,
        );
      }
      return { sizes: [...Array(full).fill(target), rem], unassignedCount: 0 };
    }
    case 'teacher_manual': {
      const full = Math.floor(n / target);
      return { sizes: Array(full).fill(target), unassignedCount: n - full * target };
    }
  }
}

export interface PolicyAnalysis {
  policy: RemainderPolicy;
  feasible: boolean;
  groupCount: number;
  summary: string;
  unassignedCount: number;
  explanation: string;
}

/** Shows the teacher the consequence of each remainder policy before generating. */
export function analyzePolicies(n: number, cfg: Omit<AllocationConfig, 'remainderPolicy'>): PolicyAnalysis[] {
  const policies: RemainderPolicy[] = ['distribute', 'separate_group', 'teacher_manual'];
  return policies.map((policy) => {
    try {
      const plan = planGroupSizes(n, { ...cfg, remainderPolicy: policy });
      const explanation =
        policy === 'teacher_manual' && plan.unassignedCount > 0
          ? `${plan.unassignedCount} student(s) must be placed manually before publication.`
          : policy === 'distribute'
            ? 'Group sizes are balanced so every group stays within the allowed range.'
            : policy === 'separate_group'
              ? 'Remaining students form one smaller group.'
              : 'Class divides exactly into groups of the target size.';
      return { policy, feasible: true, groupCount: plan.sizes.length, summary: describeSizes(plan.sizes), unassignedCount: plan.unassignedCount, explanation };
    } catch (err) {
      return { policy, feasible: false, groupCount: 0, summary: '—', unassignedCount: 0, explanation: (err as Error).message };
    }
  });
}

// ---------------------------------------------------------------------------
// Topic distribution
// ---------------------------------------------------------------------------

function capacityOf(t: TopicInput): number {
  return t.capacity ?? Number.POSITIVE_INFINITY;
}

/** Assigns topics to groups in place, respecting per-topic capacity. */
export function distributeTopics(groups: { topicId: string | null }[], topics: TopicInput[], policy: BalancePolicy, rng: Rng): void {
  const pending = groups.filter((g) => g.topicId === null);
  if (!pending.length) return;
  if (!topics.length) throw new AllocationError('At least one active topic is required to allocate topics');
  const used = new Map<string, number>(topics.map((t) => [t.id, 0]));
  for (const g of groups) if (g.topicId) used.set(g.topicId, (used.get(g.topicId) ?? 0) + 1);
  const remaining = topics.reduce((sum, t) => sum + Math.max(0, capacityOf(t) - (used.get(t.id) ?? 0)), 0);
  if (remaining < pending.length) {
    throw new AllocationError(
      `Topic capacity is insufficient: ${pending.length} group(s) need a topic but only ${remaining} slot(s) remain. Add topics or raise capacities.`,
    );
  }
  const hasRoom = (t: TopicInput) => (used.get(t.id) ?? 0) < capacityOf(t);

  if (policy === 'random') {
    for (const g of pending) {
      const open = topics.filter(hasRoom);
      const pick = open[Math.floor(rng() * open.length)];
      g.topicId = pick.id;
      used.set(pick.id, (used.get(pick.id) ?? 0) + 1);
    }
    return;
  }

  // even: always give the next group one of the least-used topics that still has room;
  // ties are broken randomly, so counts never differ by more than one unless capacity forces it.
  const order = shuffle(pending, rng);
  for (const g of order) {
    const open = topics.filter(hasRoom);
    const minUse = Math.min(...open.map((t) => used.get(t.id) ?? 0));
    const candidates = open.filter((t) => (used.get(t.id) ?? 0) === minUse);
    const pick = candidates[Math.floor(rng() * candidates.length)];
    g.topicId = pick.id;
    used.set(pick.id, minUse + 1);
  }
}

export function topicCounts(groups: { topicId: string | null; members: string[] }[], topics: TopicInput[]): Record<string, number> {
  const counts: Record<string, number> = Object.fromEntries(topics.map((t) => [t.id, 0]));
  for (const g of groups) if (g.topicId && g.members.length) counts[g.topicId] = (counts[g.topicId] ?? 0) + 1;
  return counts;
}

// ---------------------------------------------------------------------------
// Generation and validation
// ---------------------------------------------------------------------------

export function groupLabel(i: number): string {
  return `G${String(i + 1).padStart(2, '0')}`;
}

export function generateAllocation(roster: RosterEntry[], topics: TopicInput[], cfg: AllocationConfig, seed: string): AllocationResult {
  const rng = seededRng(seed);
  const ids = new Set<string>();
  for (const r of roster) {
    if (ids.has(r.enrollmentId)) throw new AllocationError('Roster contains a duplicate student');
    ids.add(r.enrollmentId);
  }
  const plan = planGroupSizes(roster.length, cfg);
  const students = shuffle(roster, rng);
  const groups: DraftGroup[] = [];
  let cursor = 0;
  plan.sizes.forEach((size, i) => {
    const members = students.slice(cursor, cursor + size);
    cursor += size;
    groups.push({
      key: cfg.mode === 'individual' ? `S-${members[0].enrollmentId}` : `N-${i + 1}`,
      label: cfg.mode === 'individual' ? members[0].rollNumber : groupLabel(i),
      topicId: null,
      members: members.map((m) => m.enrollmentId),
    });
  });
  const unassigned = students.slice(cursor).map((s) => s.enrollmentId);

  if (cfg.assignTopics) distributeTopics(groups, topics, cfg.balancePolicy, rng);

  if (cfg.mode === 'individual') {
    const roll = new Map(roster.map((r) => [r.enrollmentId, r.rollNumber]));
    groups.sort((a, b) => (roll.get(a.members[0]) ?? '').localeCompare(roll.get(b.members[0]) ?? '', undefined, { numeric: true }));
  }

  const validation = validateDraft({ groups, unassigned }, roster, topics, cfg);
  const warnings: string[] = [];
  if (!roster.length) warnings.push('The class has no eligible students.');
  if (unassigned.length) warnings.push(`${unassigned.length} student(s) are unassigned and must be placed before publication.`);
  if (validation.unusedTopicIds.length && cfg.assignTopics) warnings.push(`${validation.unusedTopicIds.length} topic(s) are unused because there are more topics than ${cfg.mode === 'group' ? 'groups' : 'students'}.`);
  return { groups, unassigned, ...validation, warnings };
}

export interface DraftValidation {
  errors: string[];
  exceptions: SizeException[];
  unusedTopicIds: string[];
  topicCounts: Record<string, number>;
}

export function validateDraft(draft: DraftPayload, roster: RosterEntry[], topics: TopicInput[], cfg: AllocationConfig): DraftValidation {
  const errors: string[] = [];
  const exceptions: SizeException[] = [];
  const eligible = new Set(roster.map((r) => r.enrollmentId));
  const seen = new Map<string, string>();
  const topicById = new Map(topics.map((t) => [t.id, t]));

  const place = (id: string, where: string) => {
    if (!eligible.has(id)) errors.push(`A student in ${where} is not on the eligible roster`);
    else if (seen.has(id)) errors.push(`A student is assigned more than once (${seen.get(id)} and ${where})`);
    else seen.set(id, where);
  };
  for (const g of draft.groups) for (const m of g.members) place(m, g.label);
  for (const m of draft.unassigned) place(m, 'unassigned');
  const omitted = [...eligible].filter((id) => !seen.has(id)).length;
  if (omitted) errors.push(`${omitted} eligible student(s) are missing from the allocation`);

  const labels = new Set<string>();
  for (const g of draft.groups) {
    if (labels.has(g.label)) errors.push(`Duplicate group label ${g.label}`);
    labels.add(g.label);
    if (g.topicId && !topicById.has(g.topicId)) errors.push(`Group ${g.label} has a topic that is not active on this task`);
    if (cfg.mode === 'individual') {
      if (g.members.length !== 1) errors.push(`Individual allocation ${g.label} must have exactly one student`);
    } else if (g.members.length > 0) {
      const min = cfg.groupMin ?? 1;
      const max = cfg.groupMax ?? Number.POSITIVE_INFINITY;
      if (g.members.length < min) exceptions.push({ groupKey: g.key, label: g.label, size: g.members.length, reason: `below minimum size ${min}` });
      if (g.members.length > max) exceptions.push({ groupKey: g.key, label: g.label, size: g.members.length, reason: `above maximum size ${max}` });
    }
  }

  const counts = topicCounts(draft.groups, topics);
  for (const t of topics) {
    if (t.capacity !== null && counts[t.id] > t.capacity) errors.push(`Topic "${t.title}" exceeds its capacity of ${t.capacity}`);
  }
  const unusedTopicIds = topics.filter((t) => !counts[t.id]).map((t) => t.id);
  return { errors, exceptions, unusedTopicIds, topicCounts: counts };
}

/** Checks a draft is publishable; returns blocking problems (empty when it can be published). */
export function publicationBlockers(draft: DraftPayload, roster: RosterEntry[], topics: TopicInput[], cfg: AllocationConfig, acceptExceptions: boolean): string[] {
  const v = validateDraft(draft, roster, topics, cfg);
  const blockers = [...v.errors];
  if (draft.unassigned.length) blockers.push(`${draft.unassigned.length} student(s) are still unassigned`);
  if (draft.groups.some((g) => g.members.length === 0)) blockers.push('Remove empty groups before publishing');
  if (cfg.assignTopics && draft.groups.some((g) => g.members.length && !g.topicId)) blockers.push('Every group needs a topic in automatic allocation mode');
  if (v.exceptions.length && !acceptExceptions) blockers.push(`${v.exceptions.length} group(s) are outside the configured size range; review and accept the exceptions to publish`);
  return blockers;
}
