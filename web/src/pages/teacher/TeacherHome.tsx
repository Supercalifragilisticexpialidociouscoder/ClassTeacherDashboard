import { ChevronRight, Plus, X } from 'lucide-react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useApi } from '../../api';
import { useAuth } from '../../auth';
import { TASK_STATUS, TYPE_LABEL, className, dayKey, fmtLongDate, greeting, plural, shortDay, weekDays } from '../../format';
import { Empty, ErrorState, Loading, Pill, Segment } from '../../ui';
import { QueueCard, SpotCard, Stat, Tip, WeekStrip } from '../../ui/dash';

type View = 'open' | 'week' | 'draft' | 'all';

/** Work received vs expected for one task, in the unit teachers think in. */
export function progress(t: any) {
  if (t.type === 'lab') {
    const received = t.lab_received ?? 0;
    return { received, total: t.student_count, text: `${received}/${t.student_count} submitted${t.lab_awaiting ? ` · ${t.lab_awaiting} to review` : ''}` };
  }
  const physical = t.type !== 'ppt';
  const received = physical ? t.collected ?? 0 : t.groups_submitted ?? 0;
  const total = physical ? t.student_count : t.groups_total;
  const text = physical ? `${received}/${total} handed in` : t.allocation_published ? `${received}/${total} uploaded` : 'Topics not assigned';
  return { received, total, text };
}

export function TeacherHome() {
  const { me, has } = useAuth();
  const [params, setParams] = useSearchParams();
  const subject = params.get('subject');
  const [view, setView] = useState<View>('open');
  const q = useApi<{ tasks: any[]; now: string }>('/tasks?as=subject_teacher');
  if (q.isLoading) return <main className="page wide"><Loading /></main>;
  if (q.error) return <main className="page wide"><ErrorState error={q.error} retry={q.refetch} /></main>;
  const now = q.data!.now;
  const tasks = q.data!.tasks.filter((t) => t.status !== 'cancelled');
  const open = tasks.filter((t) => t.status === 'published');
  const drafts = tasks.filter((t) => t.status === 'draft');
  const toMark = tasks.reduce((n, t) => n + (t.to_grade ?? 0), 0);
  const reviewed = tasks.reduce((n, t) => n + (t.marks_reviewed ?? 0), 0);
  const finalized = tasks.reduce((n, t) => n + (t.marks_finalized ?? 0), 0);
  const expected = open.reduce((n, t) => n + progress(t).total, 0);
  const received = open.reduce((n, t) => n + progress(t).received, 0);
  const week = new Set(weekDays(now).map((d) => d.key));
  const dueWeek = open.filter((t) => week.has(dayKey(new Date(t.effective_deadline))));
  const first = (me?.user.full_name ?? '').split(' ').filter((w) => !/^(Dr|Prof|Mr|Mrs|Ms)\.?$/.test(w))[0];
  const subjectName = subject ? me?.scopes.teaching.find((s) => s.classSubjectId === subject)?.subjectName : null;

  const attention: { to: string; title: string; meta: string }[] = [];
  for (const t of tasks) {
    if (t.type === 'ppt' && t.status === 'published' && !t.allocation_published) attention.push({ to: `/manage/${t.id}/topics`, title: t.title, meta: 'Assign topics to students' });
    if (t.type === 'lab' && t.status === 'draft' && !t.lab_steps) attention.push({ to: `/manage/${t.id}/steps`, title: t.title, meta: 'Add the steps' });
    else if (t.type === 'lab' && (t.lab_awaiting ?? 0) > 0) attention.push({ to: `/manage/${t.id}/work`, title: t.title, meta: `${plural(t.lab_awaiting, 'practical')} to review` });
    else if ((t.to_grade ?? 0) > 0) attention.push({ to: `/manage/${t.id}/marks`, title: t.title, meta: `${plural(t.to_grade, 'student')} to mark` });
    if ((t.marks_reviewed ?? 0) > 0 && (me?.scopes.teaching.find((s) => s.classSubjectId === t.class_subject_id)?.canFinalize ?? false)) attention.push({ to: `/manage/${t.id}/marks`, title: t.title, meta: `${plural(t.marks_reviewed, 'mark')} ready to finalise` });
    if (t.status === 'draft' && !(t.type === 'lab' && !t.lab_steps)) attention.push({ to: `/manage/${t.id}`, title: t.title, meta: 'Draft — publish when ready' });
  }

  const shown = (view === 'open' ? open : view === 'week' ? dueWeek : view === 'draft' ? drafts : tasks)
    .filter((t) => !subject || t.class_subject_id === subject)
    .sort((a, b) => +new Date(a.effective_deadline) - +new Date(b.effective_deadline));
  const queue = tasks.filter((t) => t.status !== 'draft' && progress(t).received > 0).slice(0, 5);
  const nextDue = [...open].sort((a, b) => +new Date(a.effective_deadline) - +new Date(b.effective_deadline)).find((t) => new Date(t.effective_deadline) > new Date(now));

  return (
    <main className="page wide">
      <div className="hero">
        <section className="hero-main">
          <div className="hero-head">
            <div>
              <h1>{greeting(now)}, {first}</h1>
              <p>{open.length ? `${plural(open.length, 'task')} open.` : 'No open tasks.'} {toMark ? `${plural(toMark, 'student')}’ work is waiting for marks.` : 'Nothing waiting for marks.'}</p>
            </div>
            <div className="actions">
              <Link to="/reports" className="btn">Reports</Link>
              <Link to={`/manage/new${subject ? `?classSubjectId=${subject}` : ''}`} className="btn primary"><Plus /> New task</Link>
            </div>
          </div>
          <div className="stats">
            <Stat tilt label="Waiting to be marked" value={toMark} meter={[toMark, Math.max(toMark + finalized + reviewed, 1)]}
              pill={{ text: toMark ? `in ${plural(tasks.filter((t) => t.to_grade > 0).length, 'task')}` : 'All marked' }} />
            <Stat label="Open tasks" value={open.length} meter={[dueWeek.length, Math.max(open.length, 1)]}
              pill={{ text: `${dueWeek.length} due this week`, tone: 'info' }} />
            <Stat label="Work handed in" value={expected ? Math.round((received / expected) * 100) : '—'} suffix={expected ? '%' : undefined} meter={[received, expected]} dotColor="var(--violet-2)"
              pill={{ text: `${received} of ${expected} so far`, tone: 'ok' }} />
            <Stat label="Ready to finalise" value={reviewed} meter={[finalized, Math.max(finalized + reviewed, 1)]}
              pill={{ text: `${finalized} final`, tone: reviewed ? 'warn' : 'ok' }} />
          </div>
        </section>
        <SpotCard tag="Needs your attention" title={attention.length ? `${plural(attention.length, 'thing')} need${attention.length === 1 ? 's' : ''} you` : 'You’re all caught up'}
          items={attention.slice(0, 3)} action={attention[0] ? { to: attention[0].to, label: 'Start with the first' } : undefined} />
      </div>

      <div className="columns">
        <section className="section">
          <div className="section-head">
            <div><h2>{subjectName ?? 'Your tasks'}</h2><div className="small muted" style={{ marginTop: 2 }}>{fmtLongDate(now)}</div></div>
            <Segment<View> label="Show" value={view} onChange={setView} options={[['open', 'Open'], ['week', 'This week'], ['draft', `Drafts (${drafts.length})`], ['all', 'All']]} />
          </div>
          {subject && <div className="chips" style={{ marginBottom: 12 }}><button className="chip" style={{ border: 0, cursor: 'pointer' }} onClick={() => setParams({})}>{subjectName} <X style={{ width: 14 }} /></button></div>}
          {!me?.scopes.teaching.length ? <Empty title="No subjects assigned yet">Your class teacher or the college office assigns subjects.</Empty>
            : shown.length === 0 ? <Empty title="No tasks here" action={<Link to="/manage/new" className="btn primary"><Plus /> New task</Link>} /> : (
              <ul className="list">
                {shown.map((t) => {
                  const d = shortDay(t.effective_deadline, now);
                  const st = TASK_STATUS[t.status];
                  return (
                    <li key={t.id}>
                      <Link to={`/manage/${t.id}`} className="item">
                        <div className="when">{d.day}<small>{d.time}</small></div>
                        <div className="item-main">
                          <div className="item-title">{t.title}</div>
                          <div className="item-meta">{t.subject_code} · {className(t.department_code, t.class_name)} · {TYPE_LABEL[t.type]}{t.status !== 'draft' ? ` · ${progress(t).text}` : ''}</div>
                        </div>
                        <div className="item-side">{t.status !== 'published' && <Pill tone={st.tone}>{st.label}</Pill>}<ChevronRight className="chevron" /></div>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
          <div className="section-head" style={{ marginTop: 24 }}>
            <h2>Deadlines this week</h2>
            <div className="legend"><span><i />Closed</span><span><i className="off" />Open</span></div>
          </div>
          <WeekStrip now={now} unit="deadlines" items={tasks.filter((t) => t.status !== 'draft').map((t) => ({ deadline: t.effective_deadline, done: t.status === 'closed' }))} />
        </section>

        <aside className="section">
          <div className="section-head"><h2>Marking</h2>{toMark > 0 && <span className="pill warn">{toMark} waiting</span>}</div>
          {queue.length === 0 ? <Empty title="Nothing to mark yet">Work shows up here once it’s handed in.</Empty>
            : queue.map((t) => (
              <QueueCard key={t.id} to={`/manage/${t.id}/marks`} title={t.title} meta={`${t.subject_code} · ${className(t.department_code, t.class_name)}`}
                done={t.marks_finalized ?? 0} total={t.student_count} unit="final" />
            ))}
          {nextDue && <Tip title={`Next deadline: ${shortDay(nextDue.effective_deadline, now).day}`} text={`${nextDue.subject_code} · ${nextDue.title}`} />}
          {has('class_teacher') && <Link to="/class" className="btn block" style={{ marginTop: 16 }}>My class</Link>}
        </aside>
      </div>
    </main>
  );
}
