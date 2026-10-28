import { type Client, type Queryable, dbNow, many, one } from '../../db/pool.js';
import { AppError, badRequest, conflict, deadlinePassed, notFound } from '../../lib/errors.js';
import { newSeed, seededRng } from '../../lib/rng.js';
import { type Actor, audit } from '../audit.js';
import { notify } from '../notifications.js';
import { type TaskRow, allocationPublished } from '../tasks.js';
import {
  type AllocationConfig, type DraftPayload, type RosterEntry, type TopicInput, AllocationError, analyzePolicies, distributeTopics,
  generateAllocation, groupLabel, publicationBlockers, rosterFingerprint, validateDraft,
} from './engine.js';

export interface RosterRow extends RosterEntry {
  name: string;
  studentId: string;
}

export async function eligibleRoster(q: Queryable, classId: string): Promise<RosterRow[]> {
  return many<RosterRow>(
    q,
    `SELECT e.id AS "enrollmentId", e.roll_number AS "rollNumber", u.full_name AS name, u.id AS "studentId"
       FROM enrollments e JOIN users u ON u.id = e.student_id
      WHERE e.class_id = $1 AND e.status = 'active'
      ORDER BY length(e.roll_number), e.roll_number`,
    [classId],
  );
}

export async function activeTopics(q: Queryable, taskId: string): Promise<(TopicInput & { selectable: boolean })[]> {
  return many(q, 'SELECT id, title, capacity, selectable FROM ppt_topics WHERE task_id = $1 AND is_active ORDER BY sort_order, title', [taskId]);
}

export function configOf(task: TaskRow): AllocationConfig {
  if (task.type !== 'ppt' || !task.ppt_mode) throw badRequest('This is not a PPT task');
  return {
    mode: task.ppt_mode,
    groupMin: task.group_min_size,
    groupMax: task.group_max_size,
    groupTarget: task.group_target_size,
    remainderPolicy: task.remainder_policy ?? 'distribute',
    balancePolicy: task.balance_policy ?? 'even',
    assignTopics: task.selection_mode === 'auto',
  };
}

function engineCall<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    if (err instanceof AllocationError) throw badRequest(err.message, err.details);
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Draft (pre-publication)
// ---------------------------------------------------------------------------

export async function generateDraft(c: Client, actor: Actor & { userId: string }, task: TaskRow, seed?: string) {
  if (task.status === 'cancelled' || task.status === 'closed') throw conflict('Allocation is not possible on a closed or cancelled task');
  if (await allocationPublished(c, task.id)) throw conflict('The allocation is already published; use allocation changes instead');
  const roster = await eligibleRoster(c, task.class_id);
  const topics = await activeTopics(c, task.id);
  const cfg = configOf(task);
  const s = seed ?? newSeed();
  const result = engineCall(() => generateAllocation(roster, topics, cfg, s));
  const payload: DraftPayload = { groups: result.groups, unassigned: result.unassigned };
  await c.query(
    `INSERT INTO allocation_drafts (task_id, seed, payload, roster_fingerprint, generated_by, updated_by)
     VALUES ($1, $2, $3, $4, $5, $5)
     ON CONFLICT (task_id) DO UPDATE SET seed = EXCLUDED.seed, payload = EXCLUDED.payload, roster_fingerprint = EXCLUDED.roster_fingerprint,
       generated_by = EXCLUDED.generated_by, generated_at = now(), updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [task.id, s, JSON.stringify(payload), rosterFingerprint(roster), actor.userId],
  );
  await audit(c, actor, {
    action: 'allocation.draft_generated', entityType: 'task', entityId: task.id, classId: task.class_id, taskId: task.id,
    summary: `Generated draft allocation (seed ${s}): ${result.groups.length} ${cfg.mode === 'group' ? 'groups' : 'allocations'}, ${result.unassigned.length} unassigned, ${result.unusedTopicIds.length} unused topic(s)`,
  });
  return result;
}

export type DraftOp =
  | { op: 'move'; enrollmentId: string; toGroupKey: string | null }
  | { op: 'setTopic'; groupKey: string; topicId: string | null }
  | { op: 'addGroup' }
  | { op: 'removeGroup'; groupKey: string };

export async function editDraft(c: Client, actor: Actor & { userId: string }, task: TaskRow, op: DraftOp) {
  if (await allocationPublished(c, task.id)) throw conflict('The allocation is already published');
  const draft = await one(c, 'SELECT payload FROM allocation_drafts WHERE task_id = $1 FOR UPDATE', [task.id]);
  if (!draft) throw notFound('Draft allocation');
  const payload = draft.payload as DraftPayload;
  const individual = task.ppt_mode === 'individual';
  const findGroup = (key: string) => {
    const g = payload.groups.find((x) => x.key === key);
    if (!g) throw badRequest('Unknown group');
    return g;
  };
  let summary = '';

  switch (op.op) {
    case 'move': {
      if (individual) throw badRequest('In individual mode each student has their own allocation; change topics instead');
      const from = payload.groups.find((g) => g.members.includes(op.enrollmentId));
      const inUnassigned = payload.unassigned.includes(op.enrollmentId);
      if (!from && !inUnassigned) throw badRequest('Student is not part of this draft');
      if (from) from.members = from.members.filter((m) => m !== op.enrollmentId);
      else payload.unassigned = payload.unassigned.filter((m) => m !== op.enrollmentId);
      if (op.toGroupKey) findGroup(op.toGroupKey).members.push(op.enrollmentId);
      else payload.unassigned.push(op.enrollmentId);
      summary = `Moved a student ${from ? `from ${from.label}` : 'from unassigned'} to ${op.toGroupKey ? findGroup(op.toGroupKey).label : 'unassigned'}`;
      break;
    }
    case 'setTopic': {
      const g = findGroup(op.groupKey);
      if (op.topicId) {
        const topic = await one(c, 'SELECT id FROM ppt_topics WHERE id = $1 AND task_id = $2 AND is_active', [op.topicId, task.id]);
        if (!topic) throw badRequest('Unknown topic');
      }
      g.topicId = op.topicId;
      summary = `Changed topic of ${g.label}`;
      break;
    }
    case 'addGroup': {
      if (individual) throw badRequest('Groups cannot be added in individual mode');
      const used = new Set(payload.groups.map((g) => g.label));
      let i = 0;
      while (used.has(groupLabel(i))) i++;
      payload.groups.push({ key: `M-${Date.now()}-${i}`, label: groupLabel(i), topicId: null, members: [] });
      summary = `Added empty group ${groupLabel(i)}`;
      break;
    }
    case 'removeGroup': {
      const g = findGroup(op.groupKey);
      if (g.members.length) throw badRequest('Move members out of the group before removing it');
      payload.groups = payload.groups.filter((x) => x.key !== op.groupKey);
      summary = `Removed empty group ${g.label}`;
      break;
    }
  }
  await c.query('UPDATE allocation_drafts SET payload = $2, updated_by = $3, updated_at = now() WHERE task_id = $1', [task.id, JSON.stringify(payload), actor.userId]);
  await audit(c, actor, { action: 'allocation.draft_edited', entityType: 'task', entityId: task.id, classId: task.class_id, taskId: task.id, summary });
}

export async function discardDraft(c: Client, actor: Actor, task: TaskRow) {
  const r = await c.query('DELETE FROM allocation_drafts WHERE task_id = $1', [task.id]);
  if (r.rowCount) await audit(c, actor, { action: 'allocation.draft_discarded', entityType: 'task', entityId: task.id, classId: task.class_id, taskId: task.id, summary: 'Discarded draft allocation' });
}

// ---------------------------------------------------------------------------
// Publication and post-publication changes
// ---------------------------------------------------------------------------

async function buildSnapshot(q: Queryable, taskId: string) {
  const groups = await many(q, `
    SELECT g.id, g.label, g.topic_id, t.title AS topic_title,
           coalesce(json_agg(json_build_object('enrollmentId', e.id, 'rollNumber', e.roll_number) ORDER BY e.roll_number)
                    FILTER (WHERE e.id IS NOT NULL), '[]') AS members
      FROM ppt_groups g
      LEFT JOIN ppt_topics t ON t.id = g.topic_id
      LEFT JOIN group_members gm ON gm.group_id = g.id AND gm.left_at IS NULL
      LEFT JOIN enrollments e ON e.id = gm.enrollment_id
     WHERE g.task_id = $1 AND g.status = 'active'
     GROUP BY g.id, t.title ORDER BY g.label`, [taskId]);
  return { groups };
}

async function nextVersion(c: Client, taskId: string): Promise<number> {
  const r = await one(c, 'SELECT coalesce(max(version_no), 0) + 1 AS n FROM allocation_versions WHERE task_id = $1', [taskId]);
  return r.n;
}

async function recordVersion(c: Client, task: TaskRow, actor: Actor, kind: string, reason: string | null): Promise<number> {
  const n = await nextVersion(c, task.id);
  await c.query(
    'INSERT INTO allocation_versions (task_id, version_no, kind, reason, snapshot, created_by) VALUES ($1,$2,$3,$4,$5,$6)',
    [task.id, n, kind, reason, JSON.stringify(await buildSnapshot(c, task.id)), actor.userId],
  );
  return n;
}

async function createGroup(c: Client, taskId: string, label: string, topicId: string | null, version: number): Promise<string> {
  const g = await one(c, 'INSERT INTO ppt_groups (task_id, label, topic_id, created_in_version) VALUES ($1,$2,$3,$4) RETURNING id', [taskId, label, topicId, version]);
  await c.query('INSERT INTO submissions (task_id, group_id) VALUES ($1, $2)', [taskId, g.id]);
  return g.id;
}

export async function publishDraft(c: Client, actor: Actor & { userId: string }, task: TaskRow, acceptExceptions: boolean) {
  if (task.status !== 'published') throw conflict('Publish the task before publishing its allocation');
  if (await allocationPublished(c, task.id)) throw conflict('The allocation is already published');
  const draft = await one(c, 'SELECT payload, seed FROM allocation_drafts WHERE task_id = $1 FOR UPDATE', [task.id]);
  if (!draft) throw badRequest('Generate an allocation before publishing');
  const payload = draft.payload as DraftPayload;
  const roster = await eligibleRoster(c, task.class_id);
  const topics = await activeTopics(c, task.id);
  const cfg = configOf(task);
  const blockers = publicationBlockers(payload, roster, topics, cfg, acceptExceptions);
  if (blockers.length) throw new AppError(422, 'allocation_invalid', 'The allocation cannot be published yet', blockers);
  const validation = validateDraft(payload, roster, topics, cfg);

  const byEnrollment = new Map(roster.map((r) => [r.enrollmentId, r]));
  const topicTitle = new Map(topics.map((t) => [t.id, t.title]));
  const created: { id: string; label: string; topicId: string | null; members: string[] }[] = [];
  for (const g of payload.groups) {
    if (!g.members.length) continue;
    const id = await createGroup(c, task.id, g.label, g.topicId, 1);
    await c.query(
      `INSERT INTO group_members (group_id, task_id, enrollment_id, added_by) SELECT $1, $2, unnest($3::uuid[]), $4`,
      [id, task.id, g.members, actor.userId],
    );
    created.push({ id, label: g.label, topicId: g.topicId, members: g.members });
  }
  await recordVersion(c, task, actor, 'initial', null);
  await c.query('DELETE FROM allocation_drafts WHERE task_id = $1', [task.id]);
  await audit(c, actor, {
    action: 'allocation.published', entityType: 'task', entityId: task.id, classId: task.class_id, taskId: task.id,
    summary: `Published allocation v1 (seed ${draft.seed}): ${created.length} ${cfg.mode === 'group' ? 'groups' : 'students'}${validation.exceptions.length ? `, ${validation.exceptions.length} accepted size exception(s)` : ''}`,
    after: { groups: created.length, exceptions: validation.exceptions, unusedTopics: validation.unusedTopicIds.length },
  });

  for (const g of created) {
    const users = g.members.map((m) => byEnrollment.get(m)!.studentId);
    const topic = g.topicId ? topicTitle.get(g.topicId) : null;
    await notify(c, users, {
      type: 'topic_allocated', taskId: task.id, link: `/tasks/${task.id}`, dedupeKey: `allocation:${task.id}:v1`,
      title: topic ? `Topic allocated: ${topic}` : cfg.mode === 'group' ? `You are in group ${g.label}` : 'Topic selection is open',
      body: `${task.subject_code} · ${task.title}${cfg.mode === 'group' ? ` · Group ${g.label}` : ''}${topic ? '' : ' · choose a topic from the task page'}`,
    });
  }
  return { groups: created.length };
}

export type AllocationChange =
  | { op: 'move'; enrollmentId: string; toGroupId: string }
  | { op: 'setTopic'; groupId: string; topicId: string | null };

export async function changeAllocation(c: Client, actor: Actor & { userId: string }, task: TaskRow, change: AllocationChange, reason: string) {
  if (task.status !== 'published') throw conflict('Allocation changes are only possible while the task is open');
  if (!(await allocationPublished(c, task.id))) throw conflict('The allocation has not been published yet; edit the draft instead');
  const cfg = configOf(task);
  const affected = new Set<string>();
  let before: unknown;
  let after: unknown;
  let summary: string;
  const warnings: string[] = [];

  if (change.op === 'move') {
    const enr = await one(c, `SELECT e.id, e.roll_number, e.student_id FROM enrollments e WHERE e.id = $1 AND e.class_id = $2 AND e.status = 'active'`, [change.enrollmentId, task.class_id]);
    if (!enr) throw badRequest('Student is not actively enrolled in this class');
    const current = await one(c, `SELECT gm.id, gm.group_id, g.label FROM group_members gm JOIN ppt_groups g ON g.id = gm.group_id
                                   WHERE gm.task_id = $1 AND gm.enrollment_id = $2 AND gm.left_at IS NULL FOR UPDATE OF gm`, [task.id, enr.id]);
    let targetId: string;
    let targetLabel: string;
    if (change.toGroupId === 'new') {
      const v = await nextVersion(c, task.id);
      if (cfg.mode === 'individual') {
        targetLabel = enr.roll_number;
        if (await one(c, 'SELECT 1 FROM ppt_groups WHERE task_id = $1 AND label = $2', [task.id, targetLabel])) targetLabel = `${enr.roll_number}-v${v}`;
      } else {
        const labels = new Set((await many(c, 'SELECT label FROM ppt_groups WHERE task_id = $1', [task.id])).map((r) => r.label));
        let i = 0;
        while (labels.has(groupLabel(i))) i++;
        targetLabel = groupLabel(i);
      }
      targetId = await createGroup(c, task.id, targetLabel, null, v);
    } else {
      if (cfg.mode === 'individual') throw badRequest('In individual mode a student can only be given their own allocation');
      const target = await one(c, `SELECT id, label FROM ppt_groups WHERE id = $1 AND task_id = $2 AND status = 'active' FOR UPDATE`, [change.toGroupId, task.id]);
      if (!target) throw badRequest('Target group not found');
      if (current && current.group_id === target.id) throw badRequest('The student is already in that group');
      targetId = target.id;
      targetLabel = target.label;
    }
    if (current) {
      await c.query('UPDATE group_members SET left_at = now(), removed_by = $2, change_reason = $3 WHERE id = $1', [current.id, actor.userId, reason]);
      (await many(c, 'SELECT e.student_id FROM group_members gm JOIN enrollments e ON e.id = gm.enrollment_id WHERE gm.group_id = $1 AND gm.left_at IS NULL', [current.group_id]))
        .forEach((r) => affected.add(r.student_id));
      const left = await one(c, 'SELECT count(*)::int AS n FROM group_members WHERE group_id = $1 AND left_at IS NULL', [current.group_id]);
      if (left.n === 0) await c.query(`UPDATE ppt_groups SET status = 'dissolved' WHERE id = $1`, [current.group_id]);
    }
    await c.query('INSERT INTO group_members (group_id, task_id, enrollment_id, added_by, change_reason) VALUES ($1,$2,$3,$4,$5)', [targetId, task.id, enr.id, actor.userId, reason]);
    (await many(c, 'SELECT e.student_id FROM group_members gm JOIN enrollments e ON e.id = gm.enrollment_id WHERE gm.group_id = $1 AND gm.left_at IS NULL', [targetId]))
      .forEach((r) => affected.add(r.student_id));
    before = { group: current?.label ?? null };
    after = { group: targetLabel };
    summary = `Moved ${enr.roll_number} from ${current?.label ?? 'unallocated'} to ${targetLabel}`;
    if (cfg.mode === 'group') {
      const sizes = await many(c, `SELECT g.label, count(gm.id)::int AS n FROM ppt_groups g LEFT JOIN group_members gm ON gm.group_id = g.id AND gm.left_at IS NULL
                                    WHERE g.id = ANY($1) AND g.status = 'active' GROUP BY g.label`, [[targetId, current?.group_id].filter(Boolean)]);
      for (const s of sizes) {
        if (s.n < (cfg.groupMin ?? 1) || s.n > (cfg.groupMax ?? Infinity)) warnings.push(`Group ${s.label} now has ${s.n} member(s), outside the configured range`);
      }
    }
  } else {
    const group = await one(c, `SELECT g.id, g.label, g.topic_id, t.title AS topic_title FROM ppt_groups g LEFT JOIN ppt_topics t ON t.id = g.topic_id
                                 WHERE g.id = $1 AND g.task_id = $2 AND g.status = 'active' FOR UPDATE OF g`, [change.groupId, task.id]);
    if (!group) throw badRequest('Group not found');
    let newTitle: string | null = null;
    if (change.topicId) {
      const topic = await one(c, 'SELECT id, title, capacity FROM ppt_topics WHERE id = $1 AND task_id = $2 AND is_active FOR UPDATE', [change.topicId, task.id]);
      if (!topic) throw badRequest('Topic not found');
      if (topic.capacity !== null) {
        const used = await one(c, `SELECT count(*)::int AS n FROM ppt_groups WHERE topic_id = $1 AND status = 'active' AND id <> $2`, [topic.id, group.id]);
        if (used.n >= topic.capacity) throw conflict(`Topic "${topic.title}" is at its capacity of ${topic.capacity}`);
      }
      newTitle = topic.title;
    }
    await c.query('UPDATE ppt_groups SET topic_id = $2 WHERE id = $1', [group.id, change.topicId]);
    (await many(c, 'SELECT e.student_id FROM group_members gm JOIN enrollments e ON e.id = gm.enrollment_id WHERE gm.group_id = $1 AND gm.left_at IS NULL', [group.id]))
      .forEach((r) => affected.add(r.student_id));
    before = { topic: group.topic_title };
    after = { topic: newTitle };
    summary = `Changed topic of ${group.label} from "${group.topic_title ?? 'none'}" to "${newTitle ?? 'none'}"`;
  }

  const version = await recordVersion(c, task, actor, 'change', reason);
  await audit(c, actor, { action: 'allocation.changed', entityType: 'task', entityId: task.id, classId: task.class_id, taskId: task.id, summary: `v${version}: ${summary}`, before, after, reason });
  await notify(c, [...affected], {
    type: 'allocation_changed', taskId: task.id, link: `/tasks/${task.id}`, dedupeKey: `alloc-change:${task.id}:v${version}`,
    title: `Allocation changed: ${task.title}`, body: `${summary}. Reason: ${reason}`,
  });
  return { version, warnings };
}

export async function autoFillTopics(c: Client, actor: Actor & { userId: string }, task: TaskRow) {
  if (task.status !== 'published') throw conflict('The task is not open');
  if (!(await allocationPublished(c, task.id))) throw conflict('Publish the allocation first');
  const topics = await activeTopics(c, task.id);
  await c.query('SELECT id FROM ppt_topics WHERE task_id = $1 FOR UPDATE', [task.id]);
  const groups = await many(c, `SELECT id, label, topic_id AS "topicId" FROM ppt_groups WHERE task_id = $1 AND status = 'active' ORDER BY label FOR UPDATE`, [task.id]);
  const missing = groups.filter((g) => !g.topicId);
  if (!missing.length) throw badRequest('Every group already has a topic');
  engineCall(() => distributeTopics(groups, topics, task.balance_policy ?? 'even', seededRng(newSeed())));
  for (const g of missing) await c.query('UPDATE ppt_groups SET topic_id = $2 WHERE id = $1', [g.id, g.topicId]);
  const reason = 'Automatic allocation of remaining topics';
  const version = await recordVersion(c, task, actor, 'auto_fill', reason);
  await audit(c, actor, { action: 'allocation.auto_filled', entityType: 'task', entityId: task.id, classId: task.class_id, taskId: task.id, summary: `v${version}: automatically assigned topics to ${missing.length} group(s)`, reason });
  const titles = new Map(topics.map((t) => [t.id, t.title]));
  for (const g of missing) {
    const users = (await many(c, 'SELECT e.student_id FROM group_members gm JOIN enrollments e ON e.id = gm.enrollment_id WHERE gm.group_id = $1 AND gm.left_at IS NULL', [g.id])).map((r) => r.student_id);
    await notify(c, users, { type: 'topic_allocated', taskId: task.id, link: `/tasks/${task.id}`, dedupeKey: `allocation:${task.id}:v${version}`, title: `Topic allocated: ${titles.get(g.topicId)}`, body: `${task.subject_code} · ${task.title}` });
  }
  return { assigned: missing.length, version };
}

/** Student (or group member) chooses a topic. Capacity is enforced under a row lock on the topic. */
export async function selectTopic(c: Client, actor: Actor & { userId: string }, task: TaskRow, enrollmentId: string, topicId: string) {
  if (task.selection_mode === 'auto' || !task.selection_mode) throw badRequest('Topics are allocated automatically for this task');
  if (task.status !== 'published') throw conflict('The task is not open');
  const now = await dbNow(c);
  if ((task.selection_closes_at && now > new Date(task.selection_closes_at)) || now > new Date(task.final_cutoff)) {
    throw deadlinePassed('Topic selection has closed');
  }
  const group = await one(c, `SELECT g.id, g.label, g.topic_id, sb.status AS submission_status
                                FROM group_members gm JOIN ppt_groups g ON g.id = gm.group_id JOIN submissions sb ON sb.group_id = g.id
                               WHERE gm.task_id = $1 AND gm.enrollment_id = $2 AND gm.left_at IS NULL FOR UPDATE OF g`, [task.id, enrollmentId]);
  if (!group) throw conflict('You have not been placed in a group for this task yet');
  if (group.submission_status !== 'pending') throw conflict('Your group has already submitted; ask your teacher to change the topic');
  const topic = await one(c, 'SELECT id, title, capacity, selectable FROM ppt_topics WHERE id = $1 AND task_id = $2 AND is_active FOR UPDATE', [topicId, task.id]);
  if (!topic) throw notFound('Topic');
  if (!topic.selectable) throw badRequest('This topic is not open for selection');
  if (group.topic_id === topic.id) return { changed: false };
  const counts = await one(c, `SELECT (SELECT count(*)::int FROM ppt_groups WHERE task_id = $1 AND status = 'active') AS groups,
                                      (SELECT count(*)::int FROM ppt_topics WHERE task_id = $1 AND is_active) AS topics`, [task.id]);
  const capacity = topic.capacity ?? Math.ceil(counts.groups / Math.max(1, counts.topics));
  const taken = await one(c, `SELECT count(*)::int AS n FROM ppt_groups WHERE topic_id = $1 AND status = 'active' AND id <> $2`, [topic.id, group.id]);
  if (taken.n >= capacity) throw conflict(`"${topic.title}" is full (${capacity} of ${capacity} taken). Choose another topic.`);
  const prev = group.topic_id ? await one(c, 'SELECT title FROM ppt_topics WHERE id = $1', [group.topic_id]) : null;
  await c.query('UPDATE ppt_groups SET topic_id = $2 WHERE id = $1', [group.id, topic.id]);
  await audit(c, actor, {
    action: 'allocation.topic_selected', entityType: 'ppt_group', entityId: group.id, classId: task.class_id, taskId: task.id,
    summary: `${task.ppt_mode === 'group' ? `Group ${group.label}` : 'Student'} selected "${topic.title}"`, before: { topic: prev?.title ?? null }, after: { topic: topic.title },
  });
  const members = (await many(c, `SELECT e.student_id FROM group_members gm JOIN enrollments e ON e.id = gm.enrollment_id WHERE gm.group_id = $1 AND gm.left_at IS NULL`, [group.id]))
    .map((r) => r.student_id).filter((id) => id !== actor.userId);
  await notify(c, members, {
    type: 'allocation_changed', taskId: task.id, link: `/tasks/${task.id}`, dedupeKey: `topic-select:${group.id}:${topic.id}:${now.toISOString()}`,
    title: `Your group selected "${topic.title}"`, body: `${task.subject_code} · ${task.title}`,
  });
  return { changed: true };
}

// ---------------------------------------------------------------------------
// Read model
// ---------------------------------------------------------------------------

export async function publishedGroups(q: Queryable, taskId: string) {
  return many(q, `
    SELECT g.id, g.label, g.topic_id, t.title AS topic_title, g.created_in_version,
           sb.id AS submission_id, sb.status AS submission_status, sb.current_version_no, sb.last_submitted_at, sb.is_late, sb.accepted_at,
           coalesce(json_agg(json_build_object('enrollmentId', e.id, 'rollNumber', e.roll_number, 'name', u.full_name, 'joinedAt', gm.joined_at)
                    ORDER BY length(e.roll_number), e.roll_number) FILTER (WHERE e.id IS NOT NULL), '[]') AS members
      FROM ppt_groups g
      JOIN submissions sb ON sb.group_id = g.id
      LEFT JOIN ppt_topics t ON t.id = g.topic_id
      LEFT JOIN group_members gm ON gm.group_id = g.id AND gm.left_at IS NULL
      LEFT JOIN enrollments e ON e.id = gm.enrollment_id
      LEFT JOIN users u ON u.id = e.student_id
     WHERE g.task_id = $1 AND g.status = 'active'
     GROUP BY g.id, t.title, sb.id
     ORDER BY length(g.label), g.label`, [taskId]);
}

export async function allocationView(q: Queryable, task: TaskRow, canManage: boolean) {
  const roster = await eligibleRoster(q, task.class_id);
  const topics = await activeTopics(q, task.id);
  const cfg = configOf(task);
  const published = await allocationPublished(q, task.id);
  const rosterById = new Map(roster.map((r) => [r.enrollmentId, r]));

  let draft = null;
  if (canManage && !published) {
    const d = await one(q, `SELECT d.*, u.full_name AS generated_by_name FROM allocation_drafts d JOIN users u ON u.id = d.generated_by WHERE d.task_id = $1`, [task.id]);
    if (d) {
      const payload = d.payload as DraftPayload;
      const validation = validateDraft(payload, roster, topics, cfg);
      draft = {
        seed: d.seed,
        generatedAt: d.generated_at,
        generatedBy: d.generated_by_name,
        stale: d.roster_fingerprint !== rosterFingerprint(roster),
        groups: payload.groups.map((g) => ({ ...g, members: g.members.map((m) => rosterById.get(m) ?? { enrollmentId: m, rollNumber: '?', name: 'No longer eligible' }) })),
        unassigned: payload.unassigned.map((m) => rosterById.get(m) ?? { enrollmentId: m, rollNumber: '?', name: 'No longer eligible' }),
        validation,
        blockers: publicationBlockers(payload, roster, topics, cfg, false),
      };
    }
  }

  const groups = published ? await publishedGroups(q, task.id) : [];
  const placed = new Set(groups.flatMap((g: any) => g.members.map((m: any) => m.enrollmentId)));
  const versions = published
    ? await many(q, `SELECT v.version_no, v.kind, v.reason, v.created_at, u.full_name AS created_by_name FROM allocation_versions v
                      LEFT JOIN users u ON u.id = v.created_by WHERE v.task_id = $1 ORDER BY v.version_no DESC`, [task.id])
    : [];
  const counts: Record<string, number> = Object.fromEntries(topics.map((t) => [t.id, 0]));
  for (const g of groups as any[]) if (g.topic_id) counts[g.topic_id] = (counts[g.topic_id] ?? 0) + 1;

  return {
    config: cfg,
    selectionMode: task.selection_mode,
    selectionClosesAt: task.selection_closes_at,
    published,
    rosterSize: roster.length,
    topics: topics.map((t) => ({ ...t, assignedCount: counts[t.id] ?? 0 })),
    policyAnalysis: cfg.mode === 'group' && canManage ? analyzePolicies(roster.length, cfg) : null,
    draft,
    groups,
    unallocated: published ? roster.filter((r) => !placed.has(r.enrollmentId)) : [],
    versions,
  };
}
