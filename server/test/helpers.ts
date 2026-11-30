import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { hashPassword } from '../src/auth/password.js';
import { loadConfig } from '../src/config.js';
import { migrate } from '../src/db/migrate.js';
import { type Pool, createPool, one } from '../src/db/pool.js';
import { LocalStorage, type StorageDriver } from '../src/storage/index.js';
import { type Session, api, login } from '../scripts/lib/inject-client.js';

export const PASSWORD = 'Testing-pass-2026';
export const TEST_DB = process.env.TEST_DATABASE_URL ?? 'postgres://localhost:5432/classflow_test';

let cachedHash: string | null = null;

export interface Fixtures {
  classA: string;
  classB: string;
  csNet: string; // class A · NET  (teacherA, can finalize)
  csDb: string; // class A · DBMS (teacherB, cannot finalize)
  csLab: string; // class A · LAB  (teacherA)
  csNetB: string; // class B · NET  (teacherB)
  users: Record<'admin' | 'teacherA' | 'teacherB' | 'classTeacher' | 'crA' | 'crLab' | 'outsider', { id: string; email: string }>;
  studentsA: { id: string; email: string; enrollmentId: string; roll: string }[];
  studentsB: { id: string; email: string; enrollmentId: string; roll: string }[];
}

export interface TestContext {
  app: FastifyInstance;
  pool: Pool;
  fx: Fixtures;
  storage: StorageDriver;
  storageDir: string;
  as: (email: string) => Promise<Session>;
  close: () => Promise<void>;
}

async function resetDb(pool: Pool) {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(pool);
}

async function user(pool: Pool, email: string, name: string, roles: string[]) {
  const u = await one(pool, 'INSERT INTO users (email, full_name, password_hash) VALUES ($1,$2,$3) RETURNING id', [email, name, cachedHash]);
  for (const r of roles) await pool.query('INSERT INTO user_roles (user_id, role) VALUES ($1,$2)', [u.id, r]);
  return { id: u.id as string, email };
}

export async function buildFixtures(pool: Pool, studentCount = 12): Promise<Fixtures> {
  cachedHash ??= await hashPassword(PASSWORD);
  const dept = (await one(pool, `INSERT INTO departments (code, name) VALUES ('CSE', 'Computer Science and Engineering') RETURNING id`)).id;
  const classA = (await one(pool, `INSERT INTO class_sections (department_id, academic_year, name, year_of_study, semester) VALUES ($1, '2026-27', 'CSE-A', 3, 5) RETURNING id`, [dept])).id;
  const classB = (await one(pool, `INSERT INTO class_sections (department_id, academic_year, name, year_of_study, semester) VALUES ($1, '2026-27', 'CSE-B', 3, 5) RETURNING id`, [dept])).id;
  const subj = async (code: string, name: string) => (await one(pool, 'INSERT INTO subjects (department_id, code, name) VALUES ($1,$2,$3) RETURNING id', [dept, code, name])).id;
  const net = await subj('CS502', 'Computer Networks');
  const db = await subj('CS503', 'Database Management Systems');
  const lab = await subj('CS504', 'Operating Systems Lab');
  const cs = async (cls: string, s: string) => (await one(pool, 'INSERT INTO class_subjects (class_id, subject_id) VALUES ($1,$2) RETURNING id', [cls, s])).id;
  const csNet = await cs(classA, net);
  const csDb = await cs(classA, db);
  const csLab = await cs(classA, lab);
  const csNetB = await cs(classB, net);

  const users = {
    admin: await user(pool, 'admin@test.edu', 'System Administrator', ['admin']),
    teacherA: await user(pool, 'anitha@test.edu', 'Dr. Anitha Rao', ['subject_teacher']),
    teacherB: await user(pool, 'rakesh@test.edu', 'Prof. Rakesh Kumar', ['subject_teacher']),
    classTeacher: await user(pool, 'kavitha@test.edu', 'Dr. Kavitha Nair', ['class_teacher']),
    crA: { id: '', email: '' },
    crLab: { id: '', email: '' },
    outsider: await user(pool, 'outsider@test.edu', 'Unassigned Teacher', ['subject_teacher']),
  };
  await pool.query('INSERT INTO class_subject_teachers (class_subject_id, teacher_id, can_finalize) VALUES ($1,$2,true), ($3,$2,true), ($4,$5,false), ($6,$5,true)',
    [csNet, users.teacherA.id, csLab, csDb, users.teacherB.id, csNetB]);
  await pool.query('INSERT INTO class_teachers (class_id, teacher_id, can_finalize) VALUES ($1,$2,true)', [classA, users.classTeacher.id]);

  const enroll = async (cls: string, prefix: string, n: number) => {
    const out: Fixtures['studentsA'] = [];
    for (let i = 1; i <= n; i++) {
      const roll = `${prefix}${String(i).padStart(3, '0')}`;
      const u = await user(pool, `${roll.toLowerCase()}@student.test.edu`, `Student ${roll}`, ['student']);
      const e = await one(pool, 'INSERT INTO enrollments (class_id, student_id, roll_number) VALUES ($1,$2,$3) RETURNING id', [cls, u.id, roll]);
      out.push({ ...u, enrollmentId: e.id, roll });
    }
    return out;
  };
  const studentsA = await enroll(classA, '23CSA', studentCount);
  const studentsB = await enroll(classB, '23CSB', 6);

  // CRs are students of class A with the CR role and explicit scopes.
  users.crA = { id: studentsA[0].id, email: studentsA[0].email };
  users.crLab = { id: studentsA[1].id, email: studentsA[1].email };
  await pool.query(`INSERT INTO user_roles (user_id, role) VALUES ($1, 'cr'), ($2, 'cr')`, [users.crA.id, users.crLab.id]);
  await pool.query('INSERT INTO cr_assignments (class_id, user_id, class_subject_id, can_upload_on_behalf) VALUES ($1,$2,NULL,true), ($1,$3,$4,false)', [classA, users.crA.id, users.crLab.id, csLab]);

  return { classA, classB, csNet, csDb, csLab, csNetB, users, studentsA, studentsB };
}

export async function setup(opts: { students?: number; storage?: (dir: string) => StorageDriver } = {}): Promise<TestContext> {
  const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'classflow-test-'));
  const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL: TEST_DB, STORAGE_LOCAL_DIR: storageDir, JOBS_ENABLED: 'false', LOGIN_MAX_ATTEMPTS: '3' } as any);
  const pool = createPool(TEST_DB, 20);
  await resetDb(pool);
  const fx = await buildFixtures(pool, opts.students ?? 12);
  const storage = opts.storage ? opts.storage(storageDir) : new LocalStorage(storageDir);
  const app = await buildApp({ config, pool, storage });
  const sessions = new Map<string, Session>();
  return {
    app, pool, fx, storage, storageDir,
    as: async (email) => {
      if (!sessions.has(email)) sessions.set(email, await login(app, email, PASSWORD));
      return sessions.get(email)!;
    },
    close: async () => {
      await app.close();
      await pool.end();
      fs.rmSync(storageDir, { recursive: true, force: true });
    },
  };
}

export const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();

export function taskPayload(classSubjectId: string, type: 'ppt' | 'assignment' | 'record' | 'lab', extra: Record<string, unknown> = {}) {
  return {
    classSubjectId, type, title: `${type} task ${Math.random().toString(36).slice(2, 7)}`, description: 'Test task', maxMarks: 20,
    deadline: inHours(48), finalCutoff: inHours(96), latePolicy: 'percent_per_day', latePenaltyPercent: 10, latePenaltyCapPercent: 50,
    allowedFileTypes: ['pdf', 'pptx'], maxFileSizeMb: 5, maxResubmissions: 1,
    ...(type === 'ppt' ? { ppt: { mode: 'individual', selectionMode: 'auto', remainderPolicy: 'distribute', balancePolicy: 'even' } } : {}),
    ...extra,
  };
}

/** Moves a task's deadlines relative to now (simulates time passing) without touching other data. */
export async function setDeadlines(pool: Pool, taskId: string, deadlineOffsetHours: number, cutoffOffsetHours: number) {
  await pool.query(
    `UPDATE tasks SET original_deadline = now() + make_interval(secs => $2), effective_deadline = now() + make_interval(secs => $2),
            final_cutoff = now() + make_interval(secs => $3) WHERE id = $1`,
    [taskId, deadlineOffsetHours * 3600, cutoffOffsetHours * 3600],
  );
}

export { api };
