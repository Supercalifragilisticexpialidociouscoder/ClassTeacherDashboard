/**
 * Demo data for local development and review. NOT for production.
 *
 *   npm run seed -- --reset     drop and recreate the schema, then seed
 *
 * Master data (departments, classes, users, mappings) is inserted directly, as an administrator's
 * roster import would. Every workflow afterwards (tasks, files, allocation, submissions,
 * collection, grading) goes through the real HTTP API, so validation, permissions, audit and
 * notifications behave exactly as in production. To show history, some tasks are "time-shifted":
 * their timestamps are moved into the past; audit events keep the real time the seed ran.
 */
import fs from 'node:fs';
import path from 'node:path';
import { buildApp } from '../src/app.js';
import { hashPassword } from '../src/auth/password.js';
import { loadConfig } from '../src/config.js';
import { migrate } from '../src/db/migrate.js';
import { type Pool, createPool, many, one } from '../src/db/pool.js';
import { audit, SYSTEM_ACTOR } from '../src/services/audit.js';
import { processCutoffs } from '../src/services/jobs.js';
import { createStorage } from '../src/storage/index.js';
import { type Session, api, login, upload } from './lib/inject-client.js';
import { CN01, CN02, OS01, type PracticalDef } from './lib/lab-practicals.js';
import { makePdf } from './lib/sample-files.js';
import { terminalShot } from './lib/terminal-shot.js';

export const DEMO_PASSWORD = 'ClassFlow@2026';

const FIRST = ['Aarav', 'Aditi', 'Akash', 'Ananya', 'Arjun', 'Bhavana', 'Chaitanya', 'Deepika', 'Dhruv', 'Divya', 'Gautam', 'Harini', 'Ishaan', 'Jahnavi', 'Karthik', 'Keerthana', 'Lakshmi', 'Manoj', 'Meghana', 'Nikhil', 'Niharika', 'Pranav', 'Priya', 'Rahul', 'Rithika', 'Rohan', 'Sahana', 'Sai', 'Sanjana', 'Shreya', 'Siddharth', 'Sneha', 'Srinivas', 'Swathi', 'Tarun', 'Tejaswini', 'Varun', 'Vaishnavi', 'Vikram', 'Yamini'];
const LAST = ['Reddy', 'Sharma', 'Iyer', 'Nair', 'Rao', 'Kumar', 'Patel', 'Menon', 'Gupta', 'Varma', 'Naidu', 'Pillai', 'Joshi', 'Krishnan', 'Das', 'Bhat', 'Chowdary', 'Mishra', 'Prasad', 'Shetty'];

const days = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();

async function shiftTask(pool: Pool, taskId: string, daysBack: number) {
  const i = `make_interval(days => ${Number(daysBack)})`;
  const q = (sql: string) => pool.query(sql, [taskId]);
  await q(`UPDATE tasks SET publish_at = publish_at - ${i}, published_at = published_at - ${i}, original_deadline = original_deadline - ${i},
            effective_deadline = effective_deadline - ${i}, final_cutoff = final_cutoff - ${i}, created_at = created_at - ${i}, updated_at = updated_at - ${i} WHERE id = $1`);
  await q(`UPDATE ppt_configs SET selection_closes_at = selection_closes_at - ${i} WHERE task_id = $1`);
  await q(`UPDATE deadline_changes SET changed_at = changed_at - ${i}, prev_effective_deadline = prev_effective_deadline - ${i}, new_effective_deadline = new_effective_deadline - ${i},
            prev_final_cutoff = prev_final_cutoff - ${i}, new_final_cutoff = new_final_cutoff - ${i} WHERE task_id = $1`);
  await q(`UPDATE submissions SET first_submitted_at = first_submitted_at - ${i}, last_submitted_at = last_submitted_at - ${i}, returned_at = returned_at - ${i},
            correction_due_at = correction_due_at - ${i}, accepted_at = accepted_at - ${i} WHERE task_id = $1`);
  await q(`UPDATE submission_versions v SET submitted_at = submitted_at - ${i} FROM submissions s WHERE s.id = v.submission_id AND s.task_id = $1`);
  await q(`UPDATE collection_entries SET collected_at = collected_at - ${i}, checked_at = checked_at - ${i} WHERE task_id = $1`);
  await q(`UPDATE collection_events ev SET created_at = ev.created_at - ${i} FROM collection_entries ce WHERE ce.id = ev.entry_id AND ce.task_id = $1`);
  await q(`UPDATE marks SET entered_at = entered_at - ${i}, reviewed_at = reviewed_at - ${i}, finalized_at = finalized_at - ${i} WHERE task_id = $1`);
  await q(`UPDATE mark_revisions r SET created_at = r.created_at - ${i} FROM marks m WHERE m.id = r.mark_id AND m.task_id = $1`);
  await q(`UPDATE notifications SET created_at = created_at - ${i} WHERE task_id = $1`);
  await q(`UPDATE group_members SET joined_at = joined_at - ${i}, left_at = left_at - ${i} WHERE task_id = $1`);
  await q(`UPDATE allocation_versions SET created_at = created_at - ${i} WHERE task_id = $1`);
  await q(`UPDATE task_files SET added_at = added_at - ${i} WHERE task_id = $1`);
  await q(`UPDATE files SET created_at = created_at - ${i} WHERE task_id = $1`);
  await q(`UPDATE lab_work SET started_at = started_at - ${i}, first_submitted_at = first_submitted_at - ${i}, last_submitted_at = last_submitted_at - ${i},
            reviewed_at = reviewed_at - ${i}, updated_at = updated_at - ${i} WHERE task_id = $1`);
  await q(`UPDATE lab_attempts a SET submitted_at = a.submitted_at - ${i}, reviewed_at = a.reviewed_at - ${i} FROM lab_work w WHERE w.id = a.lab_work_id AND w.task_id = $1`);
  await q(`UPDATE lab_evidence SET added_at = added_at - ${i} WHERE task_id = $1`);
  await q(`UPDATE lab_step_entries SET done_at = done_at - ${i}, verified_at = verified_at - ${i} WHERE task_id = $1`);
}

async function main() {
  const config = loadConfig();
  if (config.NODE_ENV === 'production') throw new Error('Refusing to seed demo data with NODE_ENV=production');
  const pool = createPool(config.DATABASE_URL, 10);
  const reset = process.argv.includes('--reset');
  if (reset) {
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    if (config.STORAGE_DRIVER === 'local') fs.rmSync(path.resolve(config.STORAGE_LOCAL_DIR), { recursive: true, force: true });
  }
  await migrate(pool);
  const existing = await one(pool, 'SELECT count(*)::int AS n FROM users');
  if (existing.n > 0) {
    console.error('The database already has users. Run `npm run seed -- --reset` to wipe it and reseed.');
    process.exit(1);
  }
  const storage = createStorage(config);
  const app = await buildApp({ config: { ...config, NODE_ENV: 'test' }, pool, storage });
  const hash = await hashPassword(DEMO_PASSWORD);
  const log = (m: string) => console.log(`  · ${m}`);

  console.log('Seeding master data');
  const dept = (await one(pool, `INSERT INTO departments (code, name) VALUES ('CSE', 'Computer Science and Engineering') RETURNING id`)).id;
  await pool.query(`INSERT INTO departments (code, name) VALUES ('ECE', 'Electronics and Communication Engineering')`);
  const mkUser = async (email: string, name: string, roles: string[]) => {
    const u = await one(pool, 'INSERT INTO users (email, full_name, password_hash) VALUES ($1,$2,$3) RETURNING id', [email, name, hash]);
    for (const r of roles) await pool.query('INSERT INTO user_roles (user_id, role) VALUES ($1,$2)', [u.id, r]);
    return u.id as string;
  };
  const faculty = async (email: string, name: string, roles: string[], code: string, designation: string) => {
    const id = await mkUser(email, name, roles);
    await pool.query('INSERT INTO faculty_profiles (user_id, employee_code, department_id, designation) VALUES ($1,$2,$3,$4)', [id, code, dept, designation]);
    return id;
  };
  await mkUser('admin@classflow.local', 'System Administrator', ['admin']);
  const anitha = await faculty('anitha.rao@classflow.local', 'Dr. Anitha Rao', ['subject_teacher', 'class_teacher'], 'FAC-1021', 'Associate Professor');
  const rakesh = await faculty('rakesh.kumar@classflow.local', 'Prof. Rakesh Kumar', ['subject_teacher'], 'FAC-1034', 'Assistant Professor');
  const meera = await faculty('meera.iyer@classflow.local', 'Dr. Meera Iyer', ['subject_teacher'], 'FAC-1009', 'Professor');
  const suresh = await faculty('suresh.reddy@classflow.local', 'Prof. Suresh Reddy', ['subject_teacher'], 'FAC-1047', 'Assistant Professor');
  const kavitha = await faculty('kavitha.nair@classflow.local', 'Dr. Kavitha Nair', ['subject_teacher', 'class_teacher'], 'FAC-1015', 'Associate Professor');

  const subj = async (code: string, name: string) => (await one(pool, 'INSERT INTO subjects (department_id, code, name) VALUES ($1,$2,$3) RETURNING id', [dept, code, name])).id;
  const S = {
    cd: await subj('CS501', 'Compiler Design'), cn: await subj('CS502', 'Computer Networks'), db: await subj('CS503', 'Database Management Systems'),
    os: await subj('CS504', 'Operating Systems Lab'), se: await subj('CS505', 'Software Engineering'),
  };
  const mkClass = async (name: string) => (await one(pool, `INSERT INTO class_sections (department_id, academic_year, name, year_of_study, semester) VALUES ($1,'2026-27',$2,3,5) RETURNING id`, [dept, name])).id;
  const classA = await mkClass('CSE-A');
  const classB = await mkClass('CSE-B');
  const cs = async (cls: string, s: string, teacher: string, canFinalize = true) => {
    const id = (await one(pool, 'INSERT INTO class_subjects (class_id, subject_id) VALUES ($1,$2) RETURNING id', [cls, s])).id;
    await pool.query('INSERT INTO class_subject_teachers (class_subject_id, teacher_id, can_finalize) VALUES ($1,$2,$3)', [id, teacher, canFinalize]);
    return id as string;
  };
  const A = { cd: await cs(classA, S.cd, meera), cn: await cs(classA, S.cn, anitha), db: await cs(classA, S.db, rakesh), os: await cs(classA, S.os, suresh, false), se: await cs(classA, S.se, kavitha) };
  const B = { cd: await cs(classB, S.cd, meera), cn: await cs(classB, S.cn, anitha), se: await cs(classB, S.se, kavitha) };
  await pool.query('INSERT INTO class_teachers (class_id, teacher_id, can_finalize) VALUES ($1,$2,true), ($3,$4,true)', [classA, anitha, classB, kavitha]);

  const students: Record<string, { email: string; id: string; enrollmentId: string; roll: string }[]> = { A: [], B: [] };
  const enroll = async (cls: string, key: 'A' | 'B', start: number, n: number) => {
    for (let i = 0; i < n; i++) {
      const num = start + i;
      const roll = `23CSE${String(num).padStart(3, '0')}`;
      // Unique first/last combination for up to 160 students.
      const name = `${FIRST[num % FIRST.length]} ${LAST[(Math.floor(num / FIRST.length) * 7 + num) % LAST.length]}`;
      const email = `${roll.toLowerCase()}@student.classflow.local`;
      const id = await mkUser(email, name, ['student']);
      await pool.query('INSERT INTO student_profiles (user_id, register_number, department_id, admission_year) VALUES ($1,$2,$3,2023)', [id, `22A31A05${String(num).padStart(3, '0')}`, dept]);
      const e = await one(pool, 'INSERT INTO enrollments (class_id, student_id, roll_number) VALUES ($1,$2,$3) RETURNING id', [cls, id, roll]);
      students[key].push({ email, id, enrollmentId: e.id, roll });
    }
  };
  await enroll(classA, 'A', 1, 90);
  await enroll(classB, 'B', 101, 64);
  const crMain = students.A[0];
  const crLab = students.A[44];
  await pool.query(`INSERT INTO user_roles (user_id, role) VALUES ($1,'cr'), ($2,'cr'), ($3,'cr')`, [crMain.id, crLab.id, students.B[0].id]);
  await pool.query(`INSERT INTO cr_assignments (class_id, user_id, class_subject_id, can_upload_on_behalf) VALUES ($1,$2,NULL,true), ($1,$3,$4,false), ($5,$6,NULL,false)`,
    [classA, crMain.id, crLab.id, A.os, classB, students.B[0].id]);
  await audit(pool, SYSTEM_ACTOR, { action: 'seed.master_data', entityType: 'system', summary: 'Demo master data created by the seed script' });
  log(`2 classes, 154 students, 5 faculty, 3 CRs`);

  const sessions = new Map<string, Session>();
  const as = async (email: string) => {
    if (!sessions.has(email)) sessions.set(email, await login(app, email, DEMO_PASSWORD));
    return sessions.get(email)!;
  };
  const T = {
    anitha: await as('anitha.rao@classflow.local'), rakesh: await as('rakesh.kumar@classflow.local'), meera: await as('meera.iyer@classflow.local'),
    suresh: await as('suresh.reddy@classflow.local'), kavitha: await as('kavitha.nair@classflow.local'),
  };
  const createTask = (s: Session, body: Record<string, unknown>) => api(app, s, 'POST', '/api/tasks', {
    maxMarks: 20, latePolicy: 'percent_per_day', latePenaltyPercent: 10, latePenaltyCapPercent: 50, allowedFileTypes: ['pdf', 'pptx'], maxFileSizeMb: 25, maxResubmissions: 1, ...body,
  }).then((r) => r.id as string);
  const myGroup = async (taskId: string, st: { email: string }) => (await api(app, await as(st.email), 'GET', `/api/tasks/${taskId}/my-group`)).group;
  const submitAs = async (taskId: string, st: { email: string }, title: string) =>
    upload(app, await as(st.email), `/api/tasks/${taskId}/submissions`, `${title.replace(/[^A-Za-z0-9]+/g, '-').slice(0, 40)}.pdf`, makePdf([title, 'Presentation slides (PDF export)', `Submitted by ${st.email}`]));

  console.log('Seeding workflows through the API');

  // 1. Individual PPT, automatic allocation, open.
  const netTopics = ['TCP congestion control', 'BGP and inter-domain routing', 'IPv6 transition mechanisms', 'Software-defined networking', 'Wi-Fi 6 MAC layer', 'QUIC protocol', 'DNS security extensions', 'Network address translation', 'MPLS', 'Content delivery networks',
    'Spanning tree protocol', 'OSPF link-state routing', 'TLS 1.3 handshake', 'VLANs and trunking', 'Network function virtualisation', '5G core architecture', 'Multicast routing', 'Zero-trust networking', 'Packet scheduling and QoS', 'HTTP/3'];
  const t1 = await createTask(T.anitha, {
    classSubjectId: A.cn, type: 'ppt', title: 'Seminar: Network Protocols', description: 'Individual 10-minute seminar on an assigned networking topic.',
    instructions: 'Prepare 10–12 slides. Upload the final deck as PDF or PPTX. Cite at least two RFCs or papers.', gradingCriteria: 'Content 10, Delivery 5, Q&A 5',
    deadline: days(5), finalCutoff: days(7), ppt: { mode: 'individual', selectionMode: 'auto', remainderPolicy: 'distribute', balancePolicy: 'even' },
  });
  await api(app, T.anitha, 'PUT', `/api/tasks/${t1}/topics`, { topics: netTopics.map((title) => ({ title })) });
  await api(app, T.anitha, 'POST', `/api/tasks/${t1}/publish`);
  await api(app, T.anitha, 'POST', `/api/tasks/${t1}/allocation/draft`, {});
  await api(app, T.anitha, 'POST', `/api/tasks/${t1}/allocation/publish`, {});
  for (const st of students.A.slice(0, 41)) {
    const g = await myGroup(t1, st);
    await submitAs(t1, st, g.topic_title);
  }
  log('Seminar: Network Protocols — 90 allocated, 41 submitted');

  // 2. Group PPT, automatic allocation, now in the late window, partly graded.
  const dbTopics = ['Hospital management system', 'Railway reservation system', 'University ERP', 'E-commerce inventory', 'Library management', 'Banking core ledger', 'Food delivery platform', 'Hostel allocation'];
  const t2 = await createTask(T.rakesh, {
    classSubjectId: A.db, type: 'ppt', title: 'Mini-project presentation: DBMS case study', description: 'Group presentation of an ER design, schema and normalised tables.',
    instructions: 'One upload per group. Include ER diagram, relational schema, sample queries.', maxMarks: 25, deadline: days(6), finalCutoff: days(13), missingPolicy: 'propose_zero',
    ppt: { mode: 'group', selectionMode: 'auto', groupMinSize: 3, groupTargetSize: 4, groupMaxSize: 5, remainderPolicy: 'distribute', balancePolicy: 'even' },
  });
  await api(app, T.rakesh, 'PUT', `/api/tasks/${t2}/topics`, { topics: dbTopics.map((title) => ({ title })) });
  await api(app, T.rakesh, 'POST', `/api/tasks/${t2}/publish`);
  await api(app, T.rakesh, 'POST', `/api/tasks/${t2}/allocation/draft`, {});
  await api(app, T.rakesh, 'POST', `/api/tasks/${t2}/allocation/publish`, {});
  const groups2 = (await api(app, T.rakesh, 'GET', `/api/tasks/${t2}/allocation`)).groups as any[];
  const firstMember = (g: any) => students.A.find((s) => s.enrollmentId === g.members[0].enrollmentId)!;
  for (const g of groups2.slice(0, 12)) await submitAs(t2, firstMember(g), `${g.topic_title} — ${g.label}`);
  await shiftTask(pool, t2, 9); // deadline now 3 days ago, cutoff in 4 days
  for (const g of groups2.slice(12, 16)) await submitAs(t2, firstMember(g), `${g.topic_title} — ${g.label} (late)`);
  for (const g of groups2.slice(0, 8)) await api(app, T.rakesh, 'POST', `/api/submissions/${g.submission_id}/accept`);
  await api(app, T.rakesh, 'POST', `/api/submissions/${groups2[9].submission_id}/return`, { reason: 'Normalisation to 3NF is missing for two tables.', correctionDueAt: days(2) });
  const gradeEntries = groups2.slice(0, 8).flatMap((g, i) => g.members.map((m: any) => ({ enrollmentId: m.enrollmentId, rawScore: 17 + (i % 6), feedback: 'Clear schema; good normalisation.' })));
  await api(app, T.rakesh, 'PUT', `/api/tasks/${t2}/marks`, { entries: gradeEntries });
  const reviewIds = gradeEntries.slice(0, 20).map((e) => e.enrollmentId);
  await api(app, T.rakesh, 'POST', `/api/tasks/${t2}/marks/review`, { enrollmentIds: reviewIds });
  await api(app, T.rakesh, 'POST', `/api/tasks/${t2}/marks/finalize`, { enrollmentIds: reviewIds.slice(0, 12) });
  log(`DBMS case study — ${groups2.length} groups, 16 uploads (4 late), marks in draft/reviewed/finalized`);

  // 3. Group PPT with student topic choice.
  const cdTopics = ['Lexical analysis with DFA minimisation', 'LL(1) parsing', 'LR(1) and LALR parsing', 'Syntax-directed translation', 'Intermediate code generation', 'Register allocation by graph colouring', 'Peephole optimisation', 'Data-flow analysis', 'SSA form', 'Garbage collection in runtimes'];
  const t3 = await createTask(T.meera, {
    classSubjectId: A.cd, type: 'ppt', title: 'Compiler design seminar (choose your topic)', description: 'Groups pick a topic; each topic can be taken by at most three groups.',
    deadline: days(10), finalCutoff: days(12), ppt: { mode: 'group', selectionMode: 'hybrid', groupMinSize: 2, groupTargetSize: 3, groupMaxSize: 4, remainderPolicy: 'distribute', balancePolicy: 'even', selectionClosesAt: days(3) },
  });
  await api(app, T.meera, 'PUT', `/api/tasks/${t3}/topics`, { topics: cdTopics.map((title) => ({ title, capacity: 3 })) });
  await api(app, T.meera, 'POST', `/api/tasks/${t3}/publish`);
  await api(app, T.meera, 'POST', `/api/tasks/${t3}/allocation/draft`, {});
  await api(app, T.meera, 'POST', `/api/tasks/${t3}/allocation/publish`, {});
  const groups3 = (await api(app, T.meera, 'GET', `/api/tasks/${t3}/allocation`)).groups as any[];
  const topics3 = (await api(app, T.meera, 'GET', `/api/tasks/${t3}`)).topics as any[];
  for (const [i, g] of groups3.slice(0, 14).entries()) {
    await api(app, await as(firstMember(g).email), 'POST', `/api/tasks/${t3}/topic-selection`, { topicId: topics3[i % topics3.length].id });
  }
  log(`Compiler seminar — ${groups3.length} groups formed, 14 have chosen topics`);

  // 4. Assignment past its cutoff: missing work, proposed zeros, grading.
  const t4 = await createTask(T.rakesh, {
    classSubjectId: A.db, type: 'assignment', title: 'Assignment 1: Normalisation', description: 'Answer all five questions on functional dependencies and normal forms.',
    instructions: 'Write on A4 sheets, staple, and hand in to the CR.', maxMarks: 10, deadline: days(2), finalCutoff: days(4), latePolicy: 'flat_percent', latePenaltyPercent: 20, missingPolicy: 'propose_zero',
  });
  await upload(app, T.rakesh, `/api/tasks/${t4}/files?kind=question_paper`, 'CS503-Assignment-1.pdf', makePdf(['CS503 Database Management Systems', 'Assignment 1: Normalisation', '1. Define BCNF with an example.', '2. Find the candidate keys of R(A,B,C,D) with F = {A->B, B->C}.', '3. Decompose into 3NF.', '4. Lossless join test.', '5. Dependency preservation.']));
  await api(app, T.rakesh, 'POST', `/api/tasks/${t4}/publish`);
  const cr = await as(crMain.email);
  await api(app, cr, 'POST', `/api/tasks/${t4}/collection/actions`, { action: 'confirm', enrollmentIds: students.A.slice(0, 72).map((s) => s.enrollmentId) });
  await api(app, cr, 'POST', `/api/tasks/${t4}/collection/actions`, { action: 'verify', enrollmentIds: students.A.slice(0, 60).map((s) => s.enrollmentId) });
  await api(app, T.rakesh, 'PUT', `/api/tasks/${t4}/marks`, { entries: students.A.slice(0, 50).map((s, i) => ({ enrollmentId: s.enrollmentId, rawScore: 5 + (i % 6), feedback: '' })) });
  await api(app, T.rakesh, 'POST', `/api/tasks/${t4}/marks/review`, { enrollmentIds: students.A.slice(0, 40).map((s) => s.enrollmentId) });
  await api(app, T.rakesh, 'POST', `/api/tasks/${t4}/marks/finalize`, { enrollmentIds: students.A.slice(0, 30).map((s) => s.enrollmentId) });
  await shiftTask(pool, t4, 12);
  await processCutoffs(pool);
  log('Assignment 1: Normalisation — closed; 72 collected, 18 missing with proposed zeros');

  // 5. Observation record with CR verification.
  const t5 = await createTask(T.suresh, {
    classSubjectId: A.os, type: 'record', title: 'Lab record: Experiments 1–5', description: 'Process scheduling, synchronisation and memory management experiments.',
    instructions: 'Each experiment: aim, algorithm, program, output, result. Get each page signed.', maxMarks: 15, deadline: days(2), finalCutoff: days(5),
  });
  await upload(app, T.suresh, `/api/tasks/${t5}/files?kind=instructions`, 'OS-Lab-Record-Format.pdf', makePdf(['CS504 Operating Systems Lab', 'Record format', 'Experiments 1-5: FCFS, SJF, Round Robin, Producer-Consumer, Paging']));
  await api(app, T.suresh, 'POST', `/api/tasks/${t5}/publish`);
  const crL = await as(crLab.email);
  await api(app, crL, 'POST', `/api/tasks/${t5}/collection/actions`, { action: 'confirm', enrollmentIds: students.A.slice(0, 52).map((s) => s.enrollmentId) });
  await api(app, crL, 'POST', `/api/tasks/${t5}/collection/actions`, { action: 'verify', enrollmentIds: students.A.slice(0, 38).map((s) => s.enrollmentId) });
  await api(app, crL, 'POST', `/api/tasks/${t5}/collection/actions`, { action: 'return', enrollmentIds: students.A.slice(38, 43).map((s) => s.enrollmentId), reason: 'Output screenshots missing for experiment 4' });
  await api(app, T.suresh, 'PUT', `/api/tasks/${t5}/marks`, { entries: students.A.slice(0, 20).map((s, i) => ({ enrollmentId: s.enrollmentId, rawScore: 10 + (i % 6), feedback: '' })) });
  log('Lab record — 52 collected, 38 checked, 5 returned for correction');

  // 6. Assignment in the late window (some late collections), and an unpublished draft.
  const t6 = await createTask(T.anitha, {
    classSubjectId: A.cn, type: 'assignment', title: 'Assignment 2: IP subnetting', description: 'Subnetting and CIDR exercises.', maxMarks: 10,
    deadline: days(1), finalCutoff: days(4), latePolicy: 'percent_per_day', latePenaltyPercent: 10, latePenaltyCapPercent: 30,
  });
  await upload(app, T.anitha, `/api/tasks/${t6}/files?kind=question_paper`, 'CS502-Assignment-2.pdf', makePdf(['CS502 Computer Networks', 'Assignment 2: IP subnetting', 'Divide 172.16.0.0/16 into 12 subnets...']));
  await api(app, T.anitha, 'POST', `/api/tasks/${t6}/publish`);
  await api(app, cr, 'POST', `/api/tasks/${t6}/collection/actions`, { action: 'confirm', enrollmentIds: students.A.slice(0, 64).map((s) => s.enrollmentId) });
  await shiftTask(pool, t6, 2);
  await api(app, cr, 'POST', `/api/tasks/${t6}/collection/actions`, { action: 'confirm', enrollmentIds: students.A.slice(64, 70).map((s) => s.enrollmentId) });
  log('Assignment 2: IP subnetting — deadline passed, late window open; 6 late collections');
  await api(app, T.anitha, 'POST', `/api/tasks/${t1}/deadline`, { effectiveDeadline: days(7), finalCutoff: days(9), reason: 'Two lab sessions were cancelled for the department fest.' });
  log('Seminar: Network Protocols — deadline extended by two days');

  await createTask(T.kavitha, {
    classSubjectId: A.se, type: 'assignment', title: 'Assignment 1: UML diagrams', description: 'Use case, class and sequence diagrams for a library system.', deadline: days(14), finalCutoff: days(16),
  });

  // 7. Class B: individual PPT with an unpublished draft allocation (teacher preview state).
  const t7 = await createTask(T.anitha, {
    classSubjectId: B.cn, type: 'ppt', title: 'Seminar: Network Security', deadline: days(9), finalCutoff: days(11),
    ppt: { mode: 'individual', selectionMode: 'auto', remainderPolicy: 'distribute', balancePolicy: 'even' },
  });
  await api(app, T.anitha, 'PUT', `/api/tasks/${t7}/topics`, { topics: ['Firewalls', 'IDS/IPS', 'VPNs', 'PKI', 'DDoS mitigation', 'Email security', 'Wireless security', 'Zero-day exploits'].map((title) => ({ title })) });
  await api(app, T.anitha, 'POST', `/api/tasks/${t7}/allocation/draft`, {});
  log('CSE-B seminar — draft allocation awaiting review');

  // 8. Lab practicals (merged from LabTrack): steps with screenshot evidence, reviewed by the subject teacher.
  const labPractical = async (teacher: Session, classSubjectId: string, def: PracticalDef, due: number, cutoff: number) => {
    const id = await createTask(teacher, {
      classSubjectId, type: 'lab', title: def.title, description: def.objective, instructions: def.instructions, maxMarks: 10,
      deadline: days(due), finalCutoff: days(cutoff), latePolicy: 'percent_per_day', latePenaltyPercent: 10, latePenaltyCapPercent: 50,
    });
    const steps = (await api(app, teacher, 'PUT', `/api/tasks/${id}/lab-steps`, {
      steps: def.steps.map(({ title, instructions, expectedOutput }) => ({ title, instructions, expectedOutput })),
    })).steps as { id: string }[];
    await api(app, teacher, 'POST', `/api/tasks/${id}/publish`);
    return { id, steps, def };
  };
  type Lab = Awaited<ReturnType<typeof labPractical>>;
  type Student = (typeof students.A)[number];
  const doLab = async (lab: Lab, list: Student[], opts: { upto?: (i: number) => number; submit?: boolean; override?: Record<string, string[]> } = {}) => {
    for (const [n, st] of list.entries()) {
      const s = await as(st.email);
      const user = st.roll.toLowerCase();
      const lines = { ...lab.def.lines(user, students.A.indexOf(st)), ...opts.override };
      const upto = opts.upto ? opts.upto(n) : lab.steps.length;
      for (let i = 0; i < upto; i++) {
        const key = lab.def.steps[i].key;
        await upload(app, s, `/api/tasks/${lab.id}/lab/steps/${lab.steps[i].id}/evidence`, `${key}-terminal.png`, terminalShot(user, lines[key], lab.def.shotStyle));
        await api(app, s, 'PUT', `/api/tasks/${lab.id}/lab/steps/${lab.steps[i].id}`, { done: true });
      }
      if (opts.submit) await api(app, s, 'POST', `/api/tasks/${lab.id}/lab/submit`);
    }
  };
  const reviewLab = async (teacher: Session, lab: Lab, list: Student[], decision: 'approved' | 'returned', remarks: (i: number) => string, score?: (i: number) => number, unverified?: string) => {
    const rows = (await api(app, teacher, 'GET', `/api/tasks/${lab.id}/lab`)).students as any[];
    for (const [i, st] of list.entries()) {
      const workId = rows.find((r) => r.enrollment_id === st.enrollmentId).work_id;
      const verifiedStepIds = lab.steps.filter((_, k) => lab.def.steps[k].key !== unverified).map((x) => x.id);
      await api(app, teacher, 'POST', `/api/lab-work/${workId}/review`, { decision, remarks: remarks(i), rawScore: score ? score(i) : null, verifiedStepIds });
    }
  };
  const SA = students.A;
  const demo = SA[5];

  const os = await labPractical(T.suresh, A.os, OS01, 9, 11);
  await doLab(os, [demo, ...SA.slice(6, 18), SA[18], SA[19]].slice(0, 13), { submit: true });
  await doLab(os, [SA[18], SA[19]], { submit: true, override: { t5: ['$ rm notes.txt'] } });
  await reviewLab(T.suresh, os, [demo, ...SA.slice(6, 18)], 'approved',
    (i) => ['Neat, complete work. All outputs match the expected results.', 'Good. Keep the prompt visible in every screenshot as you did here.', 'All five steps verified.'][i % 3], (i) => [9, 8, 10, 7, 9, 8][i % 6]);
  await reviewLab(T.suresh, os, [SA[18], SA[19]], 'returned',
    () => 'Step 5: the screenshot does not show ls after rm, so I cannot confirm the file was deleted. Please redo step 5 and resubmit.', undefined, 't5');
  await shiftTask(pool, os.id, 2);
  await doLab(os, [...SA.slice(20, 28), SA[0], SA[44]], { submit: true });
  await shiftTask(pool, os.id, 1);
  await doLab(os, SA.slice(28, 34), { upto: (i) => 1 + (i % 4) });
  const osMarked = [demo, ...SA.slice(6, 13)].map((s) => s.enrollmentId);
  await api(app, T.suresh, 'POST', `/api/tasks/${os.id}/marks/review`, { enrollmentIds: osMarked });
  await api(app, T.anitha, 'POST', `/api/tasks/${os.id}/marks/finalize`, { enrollmentIds: osMarked.slice(0, 4) });
  log('OS Lab Practical 01 — 13 approved, 2 sent back, 10 waiting for review, 6 in progress');

  const cn1 = await labPractical(T.anitha, A.cn, CN01, 10, 12);
  await doLab(cn1, SA.slice(30, 36), { submit: true });
  await doLab(cn1, [demo], { submit: true, override: { c7: ['$ arp -a', '', 'Interface: 192.168.10.25 --- 0x7', '  Internet Address      Physical Address      Type', '  192.168.10.255        ff-ff-ff-ff-ff-ff     static', '  224.0.0.22            01-00-5e-00-00-16     static'] } });
  await reviewLab(T.anitha, cn1, SA.slice(30, 36), 'approved', () => 'Good systematic order of tests. Add a line on what you would check if only nslookup failed.', (i) => [8, 9, 7][i % 3]);
  await reviewLab(T.anitha, cn1, [demo], 'returned',
    () => 'Step 7: your ARP table has no entry for the gateway (192.168.10.1). Ping the gateway first, run arp -a again, and add your observation about DNS.', undefined, 'c7');
  await shiftTask(pool, cn1.id, 1);
  await doLab(cn1, SA.slice(36, 46), { submit: true });
  await shiftTask(pool, cn1.id, 1);
  await doLab(cn1, SA.slice(46, 51), { upto: (i) => 2 + i });
  log('CN Lab Practical 01 — 6 approved, 1 sent back, 10 waiting for review, 5 in progress');

  const cn2 = await labPractical(T.anitha, A.cn, CN02, 12, 14);
  await doLab(cn2, SA.slice(51, 55), { submit: true });
  await shiftTask(pool, cn2.id, 1);
  await doLab(cn2, SA.slice(55, 58), { upto: (i) => 1 + i });
  log('CN Lab Practical 02 — 4 waiting for review, 3 in progress');

  const counts = await many(pool, `SELECT (SELECT count(*) FROM tasks)::int AS tasks, (SELECT count(*) FROM files)::int AS files, (SELECT count(*) FROM notifications)::int AS notifications, (SELECT count(*) FROM audit_events)::int AS audit`);
  console.log('Done.', counts[0]);
  console.log(`\nSign in with any of these (password: ${DEMO_PASSWORD}):`);
  console.log('  admin@classflow.local            administrator');
  console.log('  anitha.rao@classflow.local       subject teacher (CS502) + class teacher of CSE-A');
  console.log('  rakesh.kumar@classflow.local     subject teacher (CS503)');
  console.log('  suresh.reddy@classflow.local     subject teacher (CS504 lab, cannot finalize)');
  console.log(`  ${crMain.email}  student + CR of CSE-A (all subjects, may upload on behalf)`);
  console.log(`  ${crLab.email}  student + CR for CS504 lab records`);
  console.log(`  ${students.A[5].email}  student in CSE-A (lab practicals: one approved, one sent back, one to start)`);
  await app.close();
  await pool.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
