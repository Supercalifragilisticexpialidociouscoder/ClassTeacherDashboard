import type { Grants } from '../authz/grants.js';
import { type Queryable, dbNow, many } from '../db/pool.js';
import type { Column } from '../lib/csv.js';
import { penaltyForLateSeconds } from '../lib/deadlines.js';
import { physicalStatus, pptStatus } from '../lib/status.js';

export type ReportType =
  | 'missing-ppt' | 'uncollected-assignments' | 'uncollected-records' | 'late-submissions' | 'topic-allocations'
  | 'groups-not-uploaded' | 'marks-pending-review' | 'marks-awaiting-finalization' | 'completion-rates' | 'student-history' | 'storage';

export const REPORT_TYPES: ReportType[] = [
  'missing-ppt', 'uncollected-assignments', 'uncollected-records', 'late-submissions', 'topic-allocations', 'groups-not-uploaded',
  'marks-pending-review', 'marks-awaiting-finalization', 'completion-rates', 'student-history', 'storage',
];

export const REPORT_TITLES: Record<ReportType, string> = {
  'missing-ppt': 'PPT not submitted',
  'uncollected-assignments': 'Assignments not collected',
  'uncollected-records': 'Records not collected',
  'late-submissions': 'Late submissions and penalties',
  'topic-allocations': 'Topic allocations',
  'groups-not-uploaded': 'Groups without an upload',
  'marks-pending-review': 'Marks pending teacher review',
  'marks-awaiting-finalization': 'Marks awaiting finalization',
  'completion-rates': 'Completion rates by task',
  'student-history': 'Student submission history',
  storage: 'Storage usage and failed uploads',
};

/** CRs may only see collection/submission status reports — never marks or penalties. */
const CR_REPORTS: ReportType[] = ['missing-ppt', 'uncollected-assignments', 'uncollected-records', 'topic-allocations', 'groups-not-uploaded'];

export interface ReportScope {
  admin: boolean;
  classSubjectIds: string[];
  classIds: string[];
  crClassSubjectIds: string[];
  crClassIds: string[];
}

export function reportScope(g: Grants): ReportScope {
  return {
    admin: g.isAdmin,
    classSubjectIds: g.teaching.map((t) => t.classSubjectId),
    classIds: g.classTeacherOf.map((c) => c.classId),
    crClassSubjectIds: g.crScopes.filter((c) => c.classSubjectId).map((c) => c.classSubjectId!) ,
    crClassIds: g.crScopes.filter((c) => !c.classSubjectId).map((c) => c.classId),
  };
}

export function allowedReports(g: Grants): ReportType[] {
  const staff = g.isAdmin || g.teaching.length > 0 || g.classTeacherOf.length > 0;
  const list = staff ? REPORT_TYPES.filter((r) => r !== 'storage' || g.isAdmin) : [];
  if (g.crScopes.length) for (const r of CR_REPORTS) if (!list.includes(r)) list.push(r);
  return REPORT_TYPES.filter((r) => list.includes(r));
}

/** Whether the viewer may see this report with staff (non-CR) visibility for the given row. */
function staffSees(s: ReportScope, row: { class_subject_id: string; class_id: string }) {
  return s.admin || s.classSubjectIds.includes(row.class_subject_id) || s.classIds.includes(row.class_id);
}

export interface Filters {
  classId?: string;
  classSubjectId?: string;
  taskId?: string;
  enrollmentId?: string;
}

export async function workRows(q: Queryable, s: ReportScope, f: Filters, types: string[]) {
  return many(q, `
    SELECT t.id AS task_id, t.type, t.title AS task_title, t.class_subject_id, cs.class_id, t.original_deadline, t.effective_deadline, t.final_cutoff,
           t.late_policy, t.late_penalty_percent, t.late_penalty_cap_percent, t.missing_policy, t.max_marks, t.status AS task_status,
           s.code AS subject_code, s.name AS subject_name, d.code || ' ' || c.name AS class_label,
           e.id AS enrollment_id, e.roll_number, u.full_name AS student_name,
           g.id AS group_id, g.label AS group_label, tp.title AS topic_title,
           sb.status AS submission_status, sb.last_submitted_at, sb.first_submitted_at, sb.is_late AS submission_late, sb.late_seconds AS submission_late_seconds,
           sb.current_version_no, sb.accepted_at,
           ce.status AS collection_status, ce.collected_at, ce.is_late AS collection_late, ce.late_seconds AS collection_late_seconds,
           cu.full_name AS collected_by_name, ce.checked_at, ce.correction_reason,
           m.id AS mark_id, m.status AS mark_status, m.raw_score, m.final_score, m.penalty_percent, m.is_proposed_zero, m.entered_at, m.reviewed_at, m.finalized_at
      FROM tasks t
      JOIN class_subjects cs ON cs.id = t.class_subject_id
      JOIN subjects s ON s.id = cs.subject_id
      JOIN class_sections c ON c.id = cs.class_id
      JOIN departments d ON d.id = c.department_id
      JOIN enrollments e ON e.class_id = cs.class_id AND e.status = 'active'
      JOIN users u ON u.id = e.student_id
      LEFT JOIN group_members gm ON gm.task_id = t.id AND gm.enrollment_id = e.id AND gm.left_at IS NULL
      LEFT JOIN ppt_groups g ON g.id = gm.group_id
      LEFT JOIN ppt_topics tp ON tp.id = g.topic_id
      LEFT JOIN submissions sb ON sb.group_id = g.id
      LEFT JOIN collection_entries ce ON ce.task_id = t.id AND ce.enrollment_id = e.id
      LEFT JOIN users cu ON cu.id = ce.collected_by
      LEFT JOIN marks m ON m.task_id = t.id AND m.enrollment_id = e.id
     WHERE t.status IN ('published', 'closed') AND t.type = ANY($1::task_type[])
       AND ($2::boolean OR t.class_subject_id = ANY($3::uuid[]) OR cs.class_id = ANY($4::uuid[])
            OR t.class_subject_id = ANY($5::uuid[]) OR cs.class_id = ANY($6::uuid[]))
       AND ($7::uuid IS NULL OR cs.class_id = $7) AND ($8::uuid IS NULL OR t.class_subject_id = $8)
       AND ($9::uuid IS NULL OR t.id = $9) AND ($10::uuid IS NULL OR e.id = $10)
     ORDER BY t.effective_deadline DESC, length(e.roll_number), e.roll_number`,
    [types, s.admin, s.classSubjectIds, s.classIds, s.crClassSubjectIds, s.crClassIds, f.classId ?? null, f.classSubjectId ?? null, f.taskId ?? null, f.enrollmentId ?? null]);
}

const dt = (v: unknown) => (v ? new Date(v as string).toISOString() : '');

function penaltyOrZero(r: any, status: string): string {
  if (status === 'missing' && r.missing_policy === 'propose_zero') {
    return r.mark_status === 'finalized' ? 'Zero (finalized)' : r.is_proposed_zero ? 'Zero proposed (pending review)' : 'Zero will be proposed';
  }
  const late = r.type === 'ppt' ? r.submission_late_seconds : r.collection_late_seconds;
  const p = penaltyForLateSeconds(r, Number(late ?? 0));
  return p ? `${p}% late penalty` : '';
}

const STUDENT_COLS: Column<any>[] = [
  { key: 'student_name', label: 'Student', value: (r) => r.student_name },
  { key: 'roll_number', label: 'Roll number', value: (r) => r.roll_number },
  { key: 'class_label', label: 'Class', value: (r) => r.class_label },
  { key: 'subject_code', label: 'Subject', value: (r) => r.subject_code },
  { key: 'task_title', label: 'Task', value: (r) => r.task_title },
];
const DEADLINE_COLS: Column<any>[] = [
  { key: 'original_deadline', label: 'Original deadline', value: (r) => dt(r.original_deadline) },
  { key: 'effective_deadline', label: 'Effective deadline', value: (r) => dt(r.effective_deadline) },
  { key: 'final_cutoff', label: 'Final cutoff', value: (r) => dt(r.final_cutoff) },
];

export interface Report {
  type: ReportType;
  title: string;
  generatedAt: Date;
  columns: { key: string; label: string }[];
  rows: Record<string, unknown>[];
  csvColumns: Column<any>[];
}

export async function buildReport(q: Queryable, g: Grants, type: ReportType, f: Filters): Promise<Report> {
  const s = reportScope(g);
  const now = await dbNow(q);
  let cols: Column<any>[] = [];
  let rows: any[] = [];
  const statusOf = (r: any) => (r.type === 'ppt' ? pptStatus(r, r.submission_status, now) : physicalStatus(r, r.collection_status, now));
  const restrictStaff = (list: any[]) => list.filter((r) => staffSees(s, r));

  switch (type) {
    case 'missing-ppt': {
      rows = (await workRows(q, s, f, ['ppt'])).map((r) => ({ ...r, status: statusOf(r) }))
        .filter((r) => ['pending', 'overdue', 'missing', 'awaiting_allocation'].includes(r.status));
      cols = [...STUDENT_COLS,
        { key: 'topic_title', label: 'Topic', value: (r) => r.topic_title ?? '' },
        { key: 'group_label', label: 'Group', value: (r) => r.group_label ?? '' },
        ...DEADLINE_COLS,
        { key: 'status', label: 'Status', value: (r) => r.status },
        { key: 'last_submitted_at', label: 'Submitted at', value: (r) => dt(r.last_submitted_at) },
        { key: 'penalty', label: 'Penalty / zero status', value: (r) => penaltyOrZero(r, r.status) }];
      break;
    }
    case 'uncollected-assignments':
    case 'uncollected-records': {
      const t = type === 'uncollected-assignments' ? 'assignment' : 'record';
      rows = (await workRows(q, s, f, [t])).map((r) => ({ ...r, status: statusOf(r) }))
        .filter((r) => ['pending', 'overdue', 'missing', 'correction_required'].includes(r.status));
      cols = [...STUDENT_COLS, ...DEADLINE_COLS,
        { key: 'status', label: 'Status', value: (r) => r.status },
        { key: 'correction_reason', label: 'Correction reason', value: (r) => r.correction_reason ?? '' },
        { key: 'collected_at', label: 'Previously collected at', value: (r) => dt(r.collected_at) },
        { key: 'penalty', label: 'Penalty / zero status', value: (r) => penaltyOrZero(r, r.status) }];
      break;
    }
    case 'late-submissions': {
      rows = restrictStaff(await workRows(q, s, f, ['ppt', 'assignment', 'record']))
        .filter((r) => (r.type === 'ppt' ? r.submission_late : r.collection_late))
        .map((r) => {
          const lateSeconds = Number(r.type === 'ppt' ? r.submission_late_seconds : r.collection_late_seconds);
          return { ...r, status: statusOf(r), submitted_at: r.type === 'ppt' ? r.last_submitted_at : r.collected_at, late_hours: Math.round(lateSeconds / 36) / 100, penalty_percent_applied: penaltyForLateSeconds(r, lateSeconds) };
        });
      cols = [...STUDENT_COLS,
        { key: 'type', label: 'Type', value: (r) => r.type },
        { key: 'effective_deadline', label: 'Effective deadline', value: (r) => dt(r.effective_deadline) },
        { key: 'submitted_at', label: 'Submitted / collected at', value: (r) => dt(r.submitted_at) },
        { key: 'late_hours', label: 'Hours late', value: (r) => r.late_hours },
        { key: 'penalty_percent_applied', label: 'Penalty %', value: (r) => r.penalty_percent_applied },
        { key: 'mark_status', label: 'Mark status', value: (r) => r.mark_status ?? 'not graded' }];
      break;
    }
    case 'topic-allocations': {
      rows = (await workRows(q, s, f, ['ppt'])).filter((r) => r.group_id);
      cols = [...STUDENT_COLS,
        { key: 'group_label', label: 'Group', value: (r) => r.group_label },
        { key: 'topic_title', label: 'Topic', value: (r) => r.topic_title ?? 'Not yet chosen' },
        { key: 'effective_deadline', label: 'Deadline', value: (r) => dt(r.effective_deadline) }];
      break;
    }
    case 'groups-not-uploaded': {
      const work = (await workRows(q, s, f, ['ppt'])).filter((r) => r.group_id);
      const groups = new Map<string, any>();
      for (const r of work) {
        const status = statusOf(r);
        if (!['pending', 'overdue', 'missing'].includes(status)) continue;
        const gr = groups.get(r.group_id) ?? { ...r, status, members: [] as string[] };
        gr.members.push(`${r.roll_number} ${r.student_name}`);
        groups.set(r.group_id, gr);
      }
      rows = [...groups.values()].map((x) => ({ ...x, members: x.members.join('; ') }));
      cols = [
        { key: 'class_label', label: 'Class', value: (r) => r.class_label },
        { key: 'subject_code', label: 'Subject', value: (r) => r.subject_code },
        { key: 'task_title', label: 'Task', value: (r) => r.task_title },
        { key: 'group_label', label: 'Group', value: (r) => r.group_label },
        { key: 'topic_title', label: 'Topic', value: (r) => r.topic_title ?? '' },
        { key: 'members', label: 'Members', value: (r) => r.members },
        ...DEADLINE_COLS,
        { key: 'status', label: 'Status', value: (r) => r.status }];
      break;
    }
    case 'marks-pending-review': {
      rows = restrictStaff(await workRows(q, s, f, ['ppt', 'assignment', 'record'])).map((r) => ({ ...r, status: statusOf(r) }))
        .filter((r) => r.mark_status === 'draft' || (!r.mark_id && ['submitted', 'late', 'collected', 'verified'].includes(r.status)))
        .map((r) => ({ ...r, grading_state: r.mark_status === 'draft' ? (r.is_proposed_zero ? 'Proposed zero (draft)' : 'Draft mark entered') : 'Awaiting grading' }));
      cols = [...STUDENT_COLS,
        { key: 'status', label: 'Work status', value: (r) => r.status },
        { key: 'grading_state', label: 'Grading state', value: (r) => r.grading_state },
        { key: 'raw_score', label: 'Draft score', value: (r) => r.raw_score ?? '' },
        { key: 'max_marks', label: 'Max', value: (r) => r.max_marks }];
      break;
    }
    case 'marks-awaiting-finalization': {
      rows = restrictStaff(await workRows(q, s, f, ['ppt', 'assignment', 'record'])).filter((r) => r.mark_status === 'reviewed');
      cols = [...STUDENT_COLS,
        { key: 'raw_score', label: 'Score', value: (r) => r.raw_score },
        { key: 'penalty_percent', label: 'Penalty %', value: (r) => r.penalty_percent },
        { key: 'final_score', label: 'Final score', value: (r) => r.final_score },
        { key: 'max_marks', label: 'Max', value: (r) => r.max_marks },
        { key: 'reviewed_at', label: 'Reviewed at', value: (r) => dt(r.reviewed_at) }];
      break;
    }
    case 'completion-rates': {
      const work = restrictStaff(await workRows(q, s, f, ['ppt', 'assignment', 'record']));
      const byTask = new Map<string, any>();
      for (const r of work) {
        const status = statusOf(r);
        const t = byTask.get(r.task_id) ?? { task_id: r.task_id, class_label: r.class_label, subject_code: r.subject_code, task_title: r.task_title, type: r.type, effective_deadline: r.effective_deadline, total: 0, completed: 0, late: 0, outstanding: 0, missing: 0, finalized: 0 };
        t.total++;
        if (['submitted', 'late', 'collected', 'verified'].includes(status)) t.completed++;
        if (status === 'late' || (r.type !== 'ppt' && r.collection_late)) t.late++;
        if (status === 'missing') t.missing++;
        else if (['pending', 'overdue', 'returned', 'correction_required', 'awaiting_allocation'].includes(status)) t.outstanding++;
        if (r.mark_status === 'finalized') t.finalized++;
        byTask.set(r.task_id, t);
      }
      rows = [...byTask.values()].map((t) => ({ ...t, completion_rate: t.total ? Math.round((t.completed / t.total) * 1000) / 10 : 0 }));
      cols = [
        { key: 'class_label', label: 'Class', value: (r) => r.class_label },
        { key: 'subject_code', label: 'Subject', value: (r) => r.subject_code },
        { key: 'task_title', label: 'Task', value: (r) => r.task_title },
        { key: 'type', label: 'Type', value: (r) => r.type },
        { key: 'total', label: 'Students', value: (r) => r.total },
        { key: 'completed', label: 'Completed', value: (r) => r.completed },
        { key: 'late', label: 'Late', value: (r) => r.late },
        { key: 'outstanding', label: 'Outstanding', value: (r) => r.outstanding },
        { key: 'missing', label: 'Missing', value: (r) => r.missing },
        { key: 'finalized', label: 'Marks finalized', value: (r) => r.finalized },
        { key: 'completion_rate', label: 'Completion %', value: (r) => r.completion_rate }];
      break;
    }
    case 'student-history': {
      if (!f.enrollmentId) { rows = []; } else {
        rows = restrictStaff(await workRows(q, s, f, ['ppt', 'assignment', 'record'])).map((r) => ({
          ...r, status: statusOf(r), submitted_at: r.type === 'ppt' ? r.last_submitted_at : r.collected_at,
        }));
      }
      cols = [...STUDENT_COLS,
        { key: 'type', label: 'Type', value: (r) => r.type },
        { key: 'topic_title', label: 'Topic', value: (r) => r.topic_title ?? '' },
        { key: 'effective_deadline', label: 'Effective deadline', value: (r) => dt(r.effective_deadline) },
        { key: 'status', label: 'Status', value: (r) => r.status },
        { key: 'submitted_at', label: 'Submitted / collected at', value: (r) => dt(r.submitted_at) },
        { key: 'mark_status', label: 'Mark status', value: (r) => r.mark_status ?? '' },
        { key: 'final_score', label: 'Final score', value: (r) => r.final_score ?? '' },
        { key: 'max_marks', label: 'Max', value: (r) => r.max_marks }];
      break;
    }
    case 'storage': {
      if (!s.admin) { rows = []; break; }
      rows = await many(q, `
        SELECT f.purpose, coalesce(d.code || ' ' || c.name, '—') AS class_label, count(*)::int AS files,
               sum(f.size_bytes)::bigint AS bytes, count(*) FILTER (WHERE f.status = 'superseded')::int AS superseded_files
          FROM files f LEFT JOIN class_sections c ON c.id = f.class_id LEFT JOIN departments d ON d.id = c.department_id
         WHERE f.status <> 'deleted' GROUP BY f.purpose, d.code, c.name ORDER BY bytes DESC`);
      cols = [
        { key: 'purpose', label: 'Purpose', value: (r) => r.purpose },
        { key: 'class_label', label: 'Class', value: (r) => r.class_label },
        { key: 'files', label: 'Files', value: (r) => r.files },
        { key: 'superseded_files', label: 'Superseded versions', value: (r) => r.superseded_files },
        { key: 'bytes', label: 'Bytes', value: (r) => r.bytes }];
      break;
    }
  }
  return {
    type, title: REPORT_TITLES[type], generatedAt: now,
    columns: cols.map((c) => ({ key: c.key, label: c.label })),
    rows: rows.map((r) => Object.fromEntries(cols.map((c) => [c.key, c.value(r)]))),
    csvColumns: cols.map((c) => ({ ...c, value: (r: any) => r[c.key] })),
  };
}
