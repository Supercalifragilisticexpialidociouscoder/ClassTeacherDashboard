import { describe, expect, it } from 'vitest';
import {
  type AllocationConfig,
  type RosterEntry,
  type TopicInput,
  AllocationError,
  analyzePolicies,
  generateAllocation,
  planGroupSizes,
  publicationBlockers,
  validateDraft,
} from '../src/services/allocation/engine.js';

const roster = (n: number): RosterEntry[] =>
  Array.from({ length: n }, (_, i) => ({ enrollmentId: `e${i + 1}`, rollNumber: `21CS${String(i + 1).padStart(3, '0')}` }));
const topics = (k: number, capacity: number | null = null): TopicInput[] =>
  Array.from({ length: k }, (_, i) => ({ id: `t${i + 1}`, title: `Topic ${i + 1}`, capacity }));

const individual: AllocationConfig = { mode: 'individual', remainderPolicy: 'distribute', balancePolicy: 'even', assignTopics: true };
const group = (min: number, target: number, max: number, remainderPolicy: AllocationConfig['remainderPolicy'] = 'distribute'): AllocationConfig => ({
  mode: 'group', groupMin: min, groupTarget: target, groupMax: max, remainderPolicy, balancePolicy: 'even', assignTopics: true,
});

describe('individual allocation', () => {
  it('gives each of 90 students exactly one topic, spread evenly over 20 topics', () => {
    const r = generateAllocation(roster(90), topics(20), individual, 'seed-1');
    expect(r.groups).toHaveLength(90);
    expect(r.unassigned).toHaveLength(0);
    const members = r.groups.flatMap((g) => g.members);
    expect(new Set(members).size).toBe(90);
    expect(r.groups.every((g) => g.topicId)).toBe(true);
    const counts = Object.values(r.topicCounts);
    expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(1);
    expect(counts.reduce((a, b) => a + b, 0)).toBe(90);
    expect(r.unusedTopicIds).toHaveLength(0);
  });

  it('reports unused topics when there are more topics than students', () => {
    const r = generateAllocation(roster(5), topics(8), individual, 'seed-2');
    expect(r.unusedTopicIds).toHaveLength(3);
    expect(r.warnings.join(' ')).toMatch(/3 topic\(s\) are unused/);
    expect(Object.values(r.topicCounts).every((c) => c <= 1)).toBe(true);
  });

  it('is reproducible from the seed and changes with a new seed', () => {
    const a = generateAllocation(roster(30), topics(7), individual, 'same');
    const b = generateAllocation(roster(30), topics(7), individual, 'same');
    const c = generateAllocation(roster(30), topics(7), individual, 'different');
    expect(a.groups).toEqual(b.groups);
    expect(a.groups.map((g) => g.topicId)).not.toEqual(c.groups.map((g) => g.topicId));
  });

  it('respects topic capacity and fails clearly when capacity is insufficient', () => {
    const ok = generateAllocation(roster(10), topics(5, 2), individual, 's');
    expect(Object.values(ok.topicCounts).every((c) => c === 2)).toBe(true);
    expect(() => generateAllocation(roster(11), topics(5, 2), individual, 's')).toThrow(AllocationError);
  });

  it('leaves topics empty in student-choice mode', () => {
    const r = generateAllocation(roster(12), topics(4), { ...individual, assignTopics: false }, 's');
    expect(r.groups.every((g) => g.topicId === null)).toBe(true);
    expect(r.groups).toHaveLength(12);
  });
});

describe('group allocation', () => {
  it('never places a student in more than one group and covers the whole roster', () => {
    for (const n of [10, 37, 61, 90]) {
      const r = generateAllocation(roster(n), topics(9), group(3, 4, 5), `seed-${n}`);
      const all = r.groups.flatMap((g) => g.members);
      expect(all).toHaveLength(n);
      expect(new Set(all).size).toBe(n);
      expect(r.groups.every((g) => g.members.length >= 3 && g.members.length <= 5)).toBe(true);
      expect(r.exceptions).toHaveLength(0);
    }
  });

  it('distribute policy balances 90 students into groups of 4 within [3,5]', () => {
    const plan = planGroupSizes(90, group(3, 4, 5));
    expect(plan.sizes.reduce((a, b) => a + b, 0)).toBe(90);
    expect(Math.max(...plan.sizes) - Math.min(...plan.sizes)).toBeLessThanOrEqual(1);
  });

  it('separate_group refuses to create a group below the minimum size', () => {
    // 10 students in groups of 4 leaves 2; minimum is 3 -> infeasible, no invalid group created.
    expect(() => planGroupSizes(10, group(3, 4, 4, 'separate_group'))).toThrow(/below the minimum group size/);
    expect(planGroupSizes(11, group(3, 4, 4, 'separate_group')).sizes).toEqual([4, 4, 3]);
  });

  it('distribute policy reports infeasible exact sizes instead of making invalid groups', () => {
    expect(() => planGroupSizes(7, group(4, 4, 4))).toThrow(/cannot be split/);
  });

  it('teacher_manual leaves remainder students unassigned and blocks publication until placed', () => {
    const cfg = group(4, 4, 4, 'teacher_manual');
    const r = generateAllocation(roster(10), topics(3), cfg, 's');
    expect(r.groups).toHaveLength(2);
    expect(r.unassigned).toHaveLength(2);
    expect(publicationBlockers(r, roster(10), topics(3), cfg, false).join(' ')).toMatch(/still unassigned/);
  });

  it('analyzePolicies explains the consequence of each policy', () => {
    const a = analyzePolicies(10, { mode: 'group', groupMin: 3, groupTarget: 4, groupMax: 4, balancePolicy: 'even', assignTopics: true });
    const byPolicy = Object.fromEntries(a.map((p) => [p.policy, p]));
    expect(byPolicy.distribute.feasible).toBe(true);
    expect(byPolicy.distribute.summary).toBe('1 group of 4, 2 groups of 3');
    expect(byPolicy.separate_group.feasible).toBe(false);
    expect(byPolicy.teacher_manual.unassignedCount).toBe(2);
  });

  it('distributes topics across groups evenly', () => {
    const r = generateAllocation(roster(60), topics(4), group(3, 3, 3), 's');
    expect(r.groups).toHaveLength(20);
    expect(Object.values(r.topicCounts)).toEqual([5, 5, 5, 5]);
  });
});

describe('draft validation', () => {
  it('detects duplicates, omissions and size exceptions', () => {
    const cfg = group(2, 3, 3);
    const v = validateDraft(
      { groups: [{ key: 'a', label: 'G01', topicId: 't1', members: ['e1', 'e2', 'e3', 'e4'] }, { key: 'b', label: 'G02', topicId: 't1', members: ['e4'] }], unassigned: [] },
      roster(5), topics(2), cfg,
    );
    expect(v.errors.join(' ')).toMatch(/more than once/);
    expect(v.errors.join(' ')).toMatch(/missing from the allocation/);
    expect(v.exceptions.map((e) => e.label).sort()).toEqual(['G01', 'G02']);
  });

  it('requires explicit acceptance of size exceptions before publication', () => {
    const cfg = group(3, 3, 3);
    const draft = { groups: [{ key: 'a', label: 'G01', topicId: 't1', members: ['e1', 'e2', 'e3', 'e4'] }], unassigned: [] };
    expect(publicationBlockers(draft, roster(4), topics(1), cfg, false).join(' ')).toMatch(/outside the configured size range/);
    expect(publicationBlockers(draft, roster(4), topics(1), cfg, true)).toEqual([]);
  });
});
