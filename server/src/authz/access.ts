import { forbidden } from '../lib/errors.js';
import type { Grants, Role } from './grants.js';

export interface ScopeTarget {
  classId: string;
  classSubjectId: string;
}

export interface Scope {
  enrollment: { enrollmentId: string; rollNumber: string } | null;
  cr: { canUploadOnBehalf: boolean } | null;
  teacher: { canFinalize: boolean } | null;
  classTeacher: { canFinalize: boolean } | null;
  admin: boolean;
}

export function scopeFor(g: Grants, t: ScopeTarget): Scope {
  const enrollment = g.enrollments.find((e) => e.classId === t.classId) ?? null;
  const cr = g.crScopes.filter((s) => s.classId === t.classId && (s.classSubjectId === null || s.classSubjectId === t.classSubjectId));
  const teacher = g.teaching.find((s) => s.classSubjectId === t.classSubjectId) ?? null;
  const classTeacher = g.classTeacherOf.find((s) => s.classId === t.classId) ?? null;
  return {
    enrollment: enrollment && { enrollmentId: enrollment.enrollmentId, rollNumber: enrollment.rollNumber },
    cr: cr.length ? { canUploadOnBehalf: cr.some((c) => c.canUploadOnBehalf) } : null,
    teacher: teacher && { canFinalize: teacher.canFinalize },
    classTeacher: classTeacher && { canFinalize: classTeacher.canFinalize },
    admin: g.isAdmin,
  };
}

export interface TaskRef {
  class_id: string;
  class_subject_id: string;
  type: 'ppt' | 'assignment' | 'record' | 'lab';
  status: 'draft' | 'published' | 'closed' | 'cancelled';
  published_at: Date | null;
}

/**
 * The permission matrix for one task (see docs/ARCHITECTURE.md). Every protected endpoint
 * checks one of these flags server-side; the UI only uses them to decide what to show.
 * Marks are for teachers only: no student — class representatives included — can view or finalize them.
 */
export interface TaskPermissions {
  view: boolean;
  viewRoster: boolean;
  manage: boolean;
  grade: boolean;
  review: boolean;
  finalize: boolean;
  collect: boolean;
  correctCollection: boolean;
  submitOnBehalf: boolean;
  viewSubmissionFiles: boolean;
  viewMarks: boolean;
  studentEnrollmentId: string | null;
}

export function taskPermissions(g: Grants, task: TaskRef): { perms: TaskPermissions; scope: Scope } {
  const s = scopeFor(g, { classId: task.class_id, classSubjectId: task.class_subject_id });
  const released = task.published_at !== null && task.status !== 'draft';
  const staff = !!(s.teacher || s.classTeacher);
  const physical = task.type === 'assignment' || task.type === 'record';
  const crActive = !!s.cr && released;
  return {
    scope: s,
    perms: {
      view: staff || s.admin || crActive || (!!s.enrollment && released),
      viewRoster: staff || s.admin || crActive,
      manage: !!s.teacher,
      grade: !!s.teacher,
      review: staff,
      finalize: !!(s.teacher?.canFinalize || s.classTeacher?.canFinalize),
      collect: crActive && physical && (task.status === 'published' || task.status === 'closed'),
      correctCollection: physical && (crActive || !!s.teacher),
      submitOnBehalf: crActive && task.type === 'ppt' && !!s.cr?.canUploadOnBehalf,
      viewSubmissionFiles: staff,
      viewMarks: staff,
      studentEnrollmentId: released ? (s.enrollment?.enrollmentId ?? null) : null,
    },
  };
}

/** Picks the role under which an action is being authorised, for audit attribution. */
export function actingRole(s: Scope, preference: Role[]): Role {
  for (const r of preference) {
    if (r === 'subject_teacher' && s.teacher) return r;
    if (r === 'class_teacher' && s.classTeacher) return r;
    if (r === 'cr' && s.cr) return r;
    if (r === 'student' && s.enrollment) return r;
    if (r === 'admin' && s.admin) return r;
  }
  throw forbidden();
}

export function requirePerm(perms: TaskPermissions, key: keyof TaskPermissions, message?: string) {
  if (!perms[key]) throw forbidden(message);
}
