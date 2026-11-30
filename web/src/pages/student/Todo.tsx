import { ChevronRight, X } from 'lucide-react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useApi } from '../../api';
import { useAuth } from '../../auth';
import { TYPE_LABEL, WORK, dueText, dayKey, fmtLongDate, fmtShort, greeting, plural, shortDay, weekDays } from '../../format';
import { Empty, ErrorState, Loading, Pill, Segment, type Tone } from '../../ui';
import { SpotCard, Stat, Tip, WeekStrip } from '../../ui/dash';
import { DONE, TODO, nextAction } from './work';

type View = 'todo' | 'done' | 'all';

export function Todo() {
  const { me } = useAuth();
  const [params, setParams] = useSearchParams();
  const subject = params.get('subject');
  const [view, setView] = useState<View>('todo');
  const q = useApi<{ tasks: any[]; now: string }>('/tasks?as=student');

  if (q.isLoading) return <main className="page wide"><Loading /></main>;
  if (q.error) return <main className="page wide"><ErrorState error={q.error} retry={q.refetch} /></main>;
  const now = q.data!.now;
  const all = q.data!.tasks.filter((t) => t.my && t.status !== 'cancelled');
  const byDeadline = (a: any, b: any) => +new Date(a.effective_deadline) - +new Date(b.effective_deadline);
  const todo = all.filter((t) => TODO.includes(t.my.status)).sort(byDeadline);
  const done = all.filter((t) => DONE.includes(t.my.status));
  const missed = all.filter((t) => t.my.status === 'missing');
  const late = done.filter((t) => t.my.status === 'late' || t.my.collection?.isLate || t.my.lab?.isLate).length;
  const fixes = todo.filter((t) => t.my.status === 'returned' || t.my.status === 'correction_required');
  const week = new Set(weekDays(now).map((d) => d.key));
  const dueThisWeek = todo.filter((t) => week.has(dayKey(new Date(t.effective_deadline))));
  const feedback = feedbackOf(all).slice(0, 4);
  const first = (me?.user.full_name ?? '').split(' ')[0];
  const next = todo[0];

  const shown = (view === 'todo' ? todo : view === 'done' ? [...done, ...missed].sort((a, b) => byDeadline(b, a)) : [...all].sort(byDeadline))
    .filter((t) => !subject || t.subject_code === subject);

  const summary = todo.length === 0
    ? 'You’re all caught up. New work will show up here.'
    : `You have ${plural(todo.length, 'thing')} to do${next ? `. Next: ${next.title}, ${dueText(next.effective_deadline, now).replace(/^D/, 'd').replace(/^W/, 'w')}` : ''}.`;

  return (
    <main className="page wide">
      <div className="hero">
        <section className="hero-main">
          <div className="hero-head">
            <div><h1>{greeting(now)}, {first}</h1><p>{summary}</p></div>
            {next && <div className="actions"><Link to={`/task/${next.id}`} className="btn primary">Open next task</Link></div>}
          </div>
          <div className="stats">
            <Stat tilt label="Still to do" value={todo.length} meter={[todo.length, Math.max(all.length, 1)]}
              pill={{ text: dueThisWeek.length ? `${dueThisWeek.length} due this week` : 'None this week' }} />
            <Stat label="Handed in" value={done.length} suffix={`of ${all.length}`} meter={[done.length, all.length]} dotColor="var(--violet-2)"
              pill={late ? { text: `${late} late`, tone: 'warn' } : { text: 'All on time', tone: 'ok' }} />
            <Stat label="Missed" value={missed.length} meter={[missed.length, Math.max(all.length, 1)]} dotColor="var(--bad)"
              pill={missed.length ? { text: 'Talk to your teacher', tone: 'bad' } : { text: 'None missed', tone: 'ok' }} />
            <Stat label="Needs changes" value={fixes.length} meter={[fixes.length, Math.max(all.length, 1)]} dotColor="var(--warn)"
              to={fixes[0] ? `/task/${fixes[0].id}` : undefined}
              pill={fixes.length ? { text: 'Your teacher left notes', tone: 'warn' } : { text: 'Nothing to fix', tone: 'ok' }} />
          </div>
        </section>
        <SpotCard tag="Next up" title={next ? next.title : 'Nothing to do right now'}
          items={todo.slice(0, 2).map((t) => ({ to: `/task/${t.id}`, title: `${t.subject_code} · ${nextAction(t, t.my) ?? WORK[t.my.status]?.label}`, meta: dueText(t.effective_deadline, now) }))}
          action={next ? { to: `/task/${next.id}`, label: nextAction(next, next.my) ?? 'Open' } : undefined} />
      </div>

      <div className="columns">
        <section className="section">
          <div className="section-head">
            <div><h2>My work</h2><div className="small muted" style={{ marginTop: 2 }}>{fmtLongDate(now)}</div></div>
            <Segment<View> label="Show" value={view} onChange={setView} options={[['todo', `To do (${todo.length})`], ['done', 'Done'], ['all', 'All']]} />
          </div>
          {subject && <div className="chips" style={{ marginBottom: 12 }}><button className="chip" style={{ border: 0, cursor: 'pointer' }} onClick={() => setParams({})}>{subject} <X style={{ width: 14 }} /></button></div>}
          {shown.length === 0 ? <Empty title={view === 'todo' ? 'You’re all caught up' : 'Nothing here'} /> : (
            <ul className="list">
              {shown.map((t) => {
                const w = WORK[t.my.status] ?? { label: t.my.status, tone: '' };
                const d = shortDay(t.effective_deadline, now);
                const action = TODO.includes(t.my.status) ? nextAction(t, t.my) : null;
                return (
                  <li key={t.id}>
                    <Link to={`/task/${t.id}`} className="item">
                      <div className="when">{d.day}<small>{d.time}</small></div>
                      <div className="item-main">
                        <div className="item-title">{t.title}</div>
                        <div className="item-meta">{t.subject_code} · {TYPE_LABEL[t.type]}{action ? ` · ${action}` : ''}</div>
                      </div>
                      <div className="item-side"><Pill tone={w.tone}>{w.label}</Pill><ChevronRight className="chevron" /></div>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
          <div className="section-head" style={{ marginTop: 24 }}>
            <h2>This week</h2>
            <div className="legend"><span><i />Handed in</span><span><i className="off" />Still open</span></div>
          </div>
          <WeekStrip now={now} items={all.map((t) => ({ deadline: t.effective_deadline, done: DONE.includes(t.my.status) }))} />
        </section>

        <aside className="section">
          <div className="section-head"><h2>Teacher feedback</h2></div>
          {feedback.length === 0 ? <Empty title="No feedback yet">Notes from your teachers and CR show up here.</Empty> : (
            <ul className="list">
              {feedback.map((f) => (
                <li key={f.task.id}>
                  <Link to={`/task/${f.task.id}`} className="item feedback">
                    <div className="item-main">
                      <div className="item-title">{f.task.title}</div>
                      {f.text && <div className="quote">“{f.text}”</div>}
                      <div className="item-meta">{f.task.subject_code} · {fmtShort(f.at)}</div>
                    </div>
                    <div className="item-side"><Pill tone={f.tone}>{f.label}</Pill></div>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          {next && <Tip title={`Next deadline: ${shortDay(next.effective_deadline, now).day}`} text={`${next.subject_code} · ${next.title}`} />}
        </aside>
      </div>
    </main>
  );
}

/**
 * What teachers and CRs said about the student's work, newest first: lab reviews, returned or
 * accepted presentations, and record checks. Marks are never part of it.
 */
function feedbackOf(tasks: any[]) {
  const out: { task: any; at: string; label: string; tone: Tone; text: string }[] = [];
  for (const t of tasks) {
    const { lab, submission: sub, collection: col } = t.my;
    if (lab?.reviewedAt) out.push({ task: t, at: lab.reviewedAt, label: lab.status === 'approved' ? 'Approved' : lab.status === 'returned' ? 'Needs changes' : 'Resubmitted', tone: lab.status === 'approved' ? 'ok' : lab.status === 'returned' ? 'warn' : 'info', text: lab.remarks });
    if (sub?.status === 'returned') out.push({ task: t, at: sub.lastSubmittedAt, label: 'Needs changes', tone: 'warn', text: sub.returnedReason ?? '' });
    else if (sub?.acceptedAt) out.push({ task: t, at: sub.acceptedAt, label: 'Accepted', tone: 'ok', text: '' });
    if (col?.status === 'correction_required') out.push({ task: t, at: col.collectedAt, label: 'Needs changes', tone: 'warn', text: col.correctionReason ?? '' });
    else if (col?.status === 'verified' && col.checkedAt) out.push({ task: t, at: col.checkedAt, label: 'Checked', tone: 'ok', text: '' });
  }
  return out.filter((f) => f.at).sort((a, b) => +new Date(b.at) - +new Date(a.at));
}
