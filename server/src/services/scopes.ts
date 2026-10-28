import type { Grants, Role } from '../authz/grants.js';
import { type Queryable, many } from '../db/pool.js';

/** Human-readable view of a user's grants for navigation and selectors in the UI. */
export async function describeScopes(q: Queryable, g: Grants) {
  const classIds = [...new Set([
    ...g.enrollments.map((e) => e.classId), ...g.crScopes.map((c) => c.classId),
    ...g.teaching.map((t) => t.classId), ...g.classTeacherOf.map((c) => c.classId),
  ])];
  const csIds = [...new Set([...g.teaching.map((t) => t.classSubjectId), ...g.crScopes.map((c) => c.classSubjectId).filter(Boolean) as string[]])];
  const classes = classIds.length
    ? await many(q, `SELECT c.id, c.name, c.academic_year, c.semester, d.code AS department_code
                       FROM class_sections c JOIN departments d ON d.id = c.department_id WHERE c.id = ANY($1)`, [classIds])
    : [];
  const subjects = csIds.length
    ? await many(q, `SELECT cs.id, cs.class_id, s.code, s.name FROM class_subjects cs JOIN subjects s ON s.id = cs.subject_id WHERE cs.id = ANY($1)`, [csIds])
    : [];
  const cls = new Map(classes.map((c) => [c.id, c]));
  const sub = new Map(subjects.map((s) => [s.id, s]));
  const className = (id: string) => (cls.get(id) ? `${cls.get(id).department_code} ${cls.get(id).name} (${cls.get(id).academic_year})` : 'Unknown class');

  return {
    classes: classes.map((c) => {
      const roles: Role[] = [];
      if (g.enrollments.some((e) => e.classId === c.id)) roles.push('student');
      if (g.crScopes.some((x) => x.classId === c.id)) roles.push('cr');
      if (g.teaching.some((x) => x.classId === c.id)) roles.push('subject_teacher');
      if (g.classTeacherOf.some((x) => x.classId === c.id)) roles.push('class_teacher');
      return { classId: c.id, label: className(c.id), semester: c.semester, roles };
    }),
    student: g.enrollments.map((e) => ({ ...e, classLabel: className(e.classId) })),
    teaching: g.teaching.map((t) => ({
      ...t, classLabel: className(t.classId), subjectCode: sub.get(t.classSubjectId)?.code, subjectName: sub.get(t.classSubjectId)?.name,
    })),
    classTeacher: g.classTeacherOf.map((c) => ({ ...c, classLabel: className(c.classId) })),
    cr: g.crScopes.map((c) => ({
      ...c, classLabel: className(c.classId),
      subjectCode: c.classSubjectId ? sub.get(c.classSubjectId)?.code : null,
      subjectName: c.classSubjectId ? sub.get(c.classSubjectId)?.name : 'All subjects',
    })),
  };
}

export type ViewAs = Role | undefined;

/**
 * SQL predicate restricting tasks (alias t, class_subjects alias cs) to those the user may see.
 * `as` narrows to a single role's scope, used by role-specific dashboards.
 */
export function taskScopeSql(g: Grants, as: ViewAs, startIndex: number): { sql: string; params: unknown[] } {
  const want = (r: Role) => !as || as === r;
  const staffCs = want('subject_teacher') ? g.teaching.map((t) => t.classSubjectId) : [];
  const staffClasses = want('class_teacher') ? g.classTeacherOf.map((c) => c.classId) : [];
  const crCs = want('cr') ? (g.crScopes.filter((c) => c.classSubjectId).map((c) => c.classSubjectId) as string[]) : [];
  const crClasses = want('cr') ? g.crScopes.filter((c) => !c.classSubjectId).map((c) => c.classId) : [];
  const studentClasses = want('student') ? g.enrollments.map((e) => e.classId) : [];
  const admin = want('admin') && g.isAdmin;
  const i = startIndex;
  return {
    sql: `(t.class_subject_id = ANY($${i}::uuid[]) OR cs.class_id = ANY($${i + 1}::uuid[])
           OR ((t.class_subject_id = ANY($${i + 2}::uuid[]) OR cs.class_id = ANY($${i + 3}::uuid[]) OR cs.class_id = ANY($${i + 4}::uuid[]))
               AND t.published_at IS NOT NULL AND t.status <> 'draft')
           OR $${i + 5}::boolean)`,
    params: [staffCs, staffClasses, crCs, crClasses, studentClasses, admin],
  };
}

/** Class ids the user may see class-level information for, optionally limited to one role. */
export function visibleClassIds(g: Grants, as?: Role): string[] | 'all' {
  if (g.isAdmin && (!as || as === 'admin')) return 'all';
  const ids = new Set<string>();
  if (!as || as === 'class_teacher') g.classTeacherOf.forEach((c) => ids.add(c.classId));
  if (!as || as === 'subject_teacher') g.teaching.forEach((c) => ids.add(c.classId));
  if (!as || as === 'cr') g.crScopes.forEach((c) => ids.add(c.classId));
  return [...ids];
}
