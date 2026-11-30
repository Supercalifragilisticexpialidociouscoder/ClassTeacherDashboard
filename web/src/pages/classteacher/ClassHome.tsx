import { ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { qs, useApi } from '../../api';
import { useAuth } from '../../auth';
import { TYPE_LABEL, WORK, classShort, className, fmtShort, plural, shortDay } from '../../format';
import { Dialog, Empty, ErrorState, Loading, Pill, Segment } from '../../ui';
import { SpotCard, Stat } from '../../ui/dash';

type Tab = 'subjects' | 'students' | 'tasks';

export function ClassHome() {
  const params = useParams();
  const { me } = useAuth();
  const navigate = useNavigate();
  const [search] = useSearchParams();
  const mine = me?.scopes.classTeacher ?? [];
  const id = params.id ?? mine[0]?.classId;
  const [tab, setTab] = useState<Tab>(search.get('student') ? 'students' : 'subjects');
  const q = useApi<any>(id ? `/classes/${id}/overview` : null);
  const roster = useApi<{ students: any[] }>(id ? `/classes/${id}/roster` : null);
  if (!id) return <main className="page"><Empty title="No class assigned">Open a class from Admin → Classes.</Empty></main>;
  if (q.isLoading) return <main className="page wide"><Loading /></main>;
  if (q.error) return <main className="page wide"><ErrorState error={q.error} retry={q.refetch} /></main>;
  const d = q.data;
  const c = d.class;
  const qu = d.queues;
  const behind = [...(roster.data?.students ?? [])].filter((s) => s.stats && (s.stats.missing || s.stats.outstanding))
    .sort((a, b) => b.stats.missing - a.stats.missing || b.stats.outstanding - a.stats.outstanding);
  const total = d.subjects.reduce((n: number, s: any) => n + s.total, 0);
  const completed = d.subjects.reduce((n: number, s: any) => n + s.completed, 0);

  return (
    <main className="page wide">
      <div className="hero">
        <section className="hero-main">
          <div className="hero-head">
            <div>
              <h1>{className(c.department_code, c.name)}</h1>
              <p>{c.academic_year} · Year {c.year_of_study}, semester {c.semester} · {d.studentCount} students. {total ? `${Math.round((completed / total) * 100)}% of all work handed in.` : ''}</p>
            </div>
            <div className="actions">
              {mine.length > 1 && (
                <select className="select" style={{ width: 'auto' }} value={id} aria-label="Class" onChange={(e) => navigate(`/class/${e.target.value}`)}>
                  {mine.map((m) => <option key={m.classId} value={m.classId}>{classShort(m.classLabel)}</option>)}
                </select>
              )}
              <Link to={`/class/${id}/settings`} className="btn primary">Teachers & CRs</Link>
            </div>
          </div>
          <div className="stats">
            <Stat tilt label="Missing (deadline over)" value={qu.missing} meter={[qu.missing, Math.max(total, 1)]} pill={{ text: `${qu.overdue} more overdue` }} />
            <Stat label="Handed in late" value={qu.late} dotColor="var(--warn)" meter={[qu.late, Math.max(completed, 1)]} pill={{ text: `${qu.corrections + qu.returnedSubmissions} sent back for changes`, tone: 'warn' }} />
            <Stat label="Waiting for marks" value={qu.awaitingGrading} dotColor="var(--violet-2)" meter={[qu.awaitingGrading, Math.max(completed, 1)]} pill={{ text: `${qu.draftMarks} draft marks`, tone: 'info' }} />
            <Stat label="Ready to finalise" value={qu.awaitingFinalization} pill={{ text: qu.awaitingFinalization ? 'Reviewed by teachers' : 'Nothing waiting', tone: qu.awaitingFinalization ? 'warn' : 'ok' }} />
          </div>
        </section>
        <SpotCard tag="Students to follow up" title={behind.length ? `${plural(behind.length, 'student')} behind` : 'Everyone is up to date'}
          items={behind.slice(0, 3).map((s) => ({ to: `/class/${id}?student=${s.enrollment_id}`, title: s.full_name, meta: `${s.roll_number} · ${s.stats.missing} missing · ${s.stats.outstanding} to do` }))}
          action={behind.length ? { to: `/class/${id}?student=${behind[0].enrollment_id}`, label: 'Open the first' } : undefined} />
      </div>

      <section className="section" style={{ marginTop: 20 }}>
        <div className="section-head">
          <h2>{tab === 'subjects' ? 'Subjects' : tab === 'students' ? 'Students' : 'Tasks'}</h2>
          <Segment<Tab> label="Show" value={tab} onChange={setTab} options={[['subjects', 'Subjects'], ['students', 'Students'], ['tasks', 'Tasks']]} />
        </div>
        {tab === 'subjects' && d.subjects.map((s: any) => (
          <div key={s.class_subject_id} className="qcard">
            <div className="row">
              <div><div className="t">{s.code} {s.name}</div><div className="m">{s.teachers.map((x: any) => x.name).join(', ') || 'No teacher assigned'} · {plural(s.taskCount, 'task')}{s.missing ? ` · ${s.missing} missing` : ''}</div></div>
              <div className={`frac ${s.total && s.completed === s.total ? 'done' : ''}`}>{s.total ? `${s.completed} / ${s.total}` : '—'}</div>
            </div>
            <div className={`bar ${s.total && s.completed === s.total ? 'done' : ''}`}><span style={{ width: `${s.total ? (s.completed / s.total) * 100 : 0}%` }} /></div>
          </div>
        ))}
        {tab === 'students' && <Students classId={id} openId={search.get('student')} />}
        {tab === 'tasks' && (!d.tasks.length ? <Empty title="No published tasks yet" /> : (
          <ul className="list">
            {d.tasks.map((t: any) => {
              const day = shortDay(t.effective_deadline, d.now);
              return (
                <li key={t.id}>
                  <Link to={`/manage/${t.id}`} className="item">
                    <div className="when">{day.day}<small>{day.time}</small></div>
                    <div className="item-main"><div className="item-title">{t.title}</div><div className="item-meta">{t.subject_code} · {TYPE_LABEL[t.type]} · {t.completed}/{t.total} done{t.missing ? ` · ${t.missing} missing` : ''}</div></div>
                    <ChevronRight className="chevron" />
                  </Link>
                </li>
              );
            })}
          </ul>
        ))}
      </section>
    </main>
  );
}

function Students({ classId, openId }: { classId: string; openId: string | null }) {
  const [search, setSearch] = useState('');
  const [picked, setOpen] = useState<any>(null);
  const q = useApi<{ full: boolean; students: any[] }>(`/classes/${classId}/roster${qs({ q: search || undefined })}`);
  const open = picked ?? (openId ? q.data?.students.find((x) => x.enrollment_id === openId) : null);
  const [, setParams] = useSearchParams();
  const list = [...(q.data?.students ?? [])].sort((a, b) => (b.stats?.missing ?? 0) - (a.stats?.missing ?? 0) || (b.stats?.outstanding ?? 0) - (a.stats?.outstanding ?? 0));
  return (
    <>
      <div className="toolbar"><input className="input" type="search" placeholder="Search name or roll number" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search students" /></div>
      {q.isLoading ? <Loading /> : (
        <ul className="list">
          {list.map((s) => (
            <li key={s.enrollment_id}>
              <button className="item" onClick={() => setOpen(s)}>
                <div className="item-main"><div className="item-title">{s.full_name}</div><div className="item-meta">{s.roll_number}</div></div>
                <div className="item-side">
                  {s.stats?.missing > 0 && <Pill tone="bad">{s.stats.missing} missing</Pill>}
                  {s.stats?.outstanding > 0 && <Pill tone="warn">{s.stats.outstanding} to do</Pill>}
                  {s.stats && !s.stats.missing && !s.stats.outstanding && <Pill tone="ok">Up to date</Pill>}
                </div>
              </button>
            </li>
          ))}
        </ul>
      )}
      {open && <StudentHistory student={open} onClose={() => { setOpen(null); setParams({}); }} />}
    </>
  );
}

function StudentHistory({ student, onClose }: { student: any; onClose: () => void }) {
  const q = useApi<any>(`/reports/student-history?enrollmentId=${student.enrollment_id}`);
  return (
    <Dialog open onClose={onClose} title={student.full_name}>
      <p className="muted">{student.roll_number}{student.email ? ` · ${student.email}` : ''}</p>
      {q.isLoading ? <Loading /> : q.error ? <ErrorState error={q.error} /> : !q.data.rows.length ? <p className="muted">No work yet.</p> : (
        <ul className="list">
          {q.data.rows.map((r: any, i: number) => {
            const w = WORK[r.status] ?? { label: r.status, tone: '' };
            return (
              <li key={i} className="item">
                <div className="item-main"><div className="item-title">{r.task_title}</div><div className="item-meta">{r.subject_code} · due {fmtShort(r.effective_deadline)}{r.final_score !== '' && r.final_score != null ? ` · ${r.final_score}/${r.max_marks}` : ''}</div></div>
                <Pill tone={w.tone}>{w.label}</Pill>
              </li>
            );
          })}
        </ul>
      )}
    </Dialog>
  );
}
