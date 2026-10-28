import { type Queryable, many } from '../db/pool.js';

export type Role = 'student' | 'cr' | 'subject_teacher' | 'class_teacher' | 'admin';
export const ROLES: Role[] = ['student', 'cr', 'subject_teacher', 'class_teacher', 'admin'];

/**
 * Everything a user is allowed to act on. A scoped assignment only counts when the matching
 * role is also granted, so revoking a role immediately disables all of its assignments.
 */
export interface Grants {
  userId: string;
  roles: Role[];
  isAdmin: boolean;
  enrollments: { enrollmentId: string; classId: string; rollNumber: string }[];
  crScopes: { classId: string; classSubjectId: string | null; canUploadOnBehalf: boolean; canFinalize: boolean }[];
  teaching: { classSubjectId: string; classId: string; canFinalize: boolean }[];
  classTeacherOf: { classId: string; canFinalize: boolean }[];
}

export async function loadGrants(q: Queryable, userId: string): Promise<Grants> {
  const roles = (await many<{ role: Role }>(q, 'SELECT role FROM user_roles WHERE user_id = $1', [userId])).map((r) => r.role);
  const has = (r: Role) => roles.includes(r);

  const [enrollments, crScopes, teaching, classTeacherOf] = await Promise.all([
    has('student')
      ? many(q, `SELECT e.id AS "enrollmentId", e.class_id AS "classId", e.roll_number AS "rollNumber"
                   FROM enrollments e JOIN class_sections c ON c.id = e.class_id
                  WHERE e.student_id = $1 AND e.status = 'active' AND c.is_active`, [userId])
      : [],
    has('cr')
      ? many(q, `SELECT a.class_id AS "classId", a.class_subject_id AS "classSubjectId",
                        a.can_upload_on_behalf AS "canUploadOnBehalf", a.can_finalize_marks AS "canFinalize"
                   FROM cr_assignments a JOIN class_sections c ON c.id = a.class_id
                  WHERE a.user_id = $1 AND c.is_active`, [userId])
      : [],
    has('subject_teacher')
      ? many(q, `SELECT t.class_subject_id AS "classSubjectId", cs.class_id AS "classId", t.can_finalize AS "canFinalize"
                   FROM class_subject_teachers t JOIN class_subjects cs ON cs.id = t.class_subject_id
                   JOIN class_sections c ON c.id = cs.class_id
                  WHERE t.teacher_id = $1 AND c.is_active`, [userId])
      : [],
    has('class_teacher')
      ? many(q, `SELECT ct.class_id AS "classId", ct.can_finalize AS "canFinalize"
                   FROM class_teachers ct JOIN class_sections c ON c.id = ct.class_id
                  WHERE ct.teacher_id = $1 AND c.is_active`, [userId])
      : [],
  ]);

  return { userId, roles, isAdmin: has('admin'), enrollments, crScopes, teaching, classTeacherOf } as Grants;
}
