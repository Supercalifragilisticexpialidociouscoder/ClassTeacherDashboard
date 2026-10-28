import { Download } from 'lucide-react';
import { Link } from 'react-router-dom';
import { downloadUrl, useApi } from '../../api';
import { useAuth } from '../../auth';
import { Badge, ErrorState, Loading, PageHeader, Panel } from '../../components/ui';
import { TYPE_LABEL, fmtBytes, fmtDateTime, fmtRelative } from '../../format';
import { Deadline, type TaskSummary } from '../TaskListPage';

const OUTSTANDING = ['pending', 'overdue', 'returned', 'correction_required', 'awaiting_allocation'];

function useStudentTasks() {
  return useApi<{ tasks: TaskSummary[]; now: string }>('/tasks?as=student');
}

export function StudentDashboard() {
  const { me } = useAuth();
  const q = useStudentTasks();
  const notes = useApi<{ notifications: any[] }>('/notifications?limit=6');
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState error={q.error} retry={q.refetch} />;
  const now = new Date(q.data!.now).getTime();
  const tasks = q.data!.tasks.filter((t) => t.status !== 'cancelled');
  const outstanding = tasks.filter((t) => t.my && OUTSTANDING.includes(t.my.status))
    .sort((a, b) => +new Date(a.effective_deadline) - +new Date(b.effective_deadline));
  const dueSoon = outstanding.filter((t) => new Date(t.effective_deadline).getTime() - now < 7 * 86_400_000 && new Date(t.effective_deadline).getTime() >= now);
  const overdue = outstanding.filter((t) => t.my?.status === 'overdue');
  const missing = tasks.filter((t) => t.my?.status === 'missing');
  const marks = tasks.filter((t) => t.my?.mark);
  const enrollment = me?.scopes.student[0];

  return (
    <>
      <PageHeader title={`Welcome, ${me?.user.full_name.split(' ')[0]}`} sub={enrollment ? `${enrollment.classLabel} · Roll ${enrollment.rollNumber}` : undefined} />
      <div className="stack">
        <div className="figures">
          <div className="figure"><div className="label">Still to do</div><div className="value">{outstanding.length}</div></div>
          <div className="figure"><div className="label">Due in 7 days</div><div className="value">{dueSoon.length}</div></div>
          <div className="figure"><div className="label">Overdue</div><div className={`value ${overdue.length ? 'warning-text' : ''}`}>{overdue.length}</div><div className="hint">late window still open</div></div>
          <div className="figure"><div className="label">Not submitted</div><div className={`value ${missing.length ? 'danger-text' : ''}`}>{missing.length}</div><div className="hint">final cutoff passed</div></div>
          <div className="figure"><div className="label">Marks released</div><div className="value">{marks.length}</div></div>
        </div>
        <div className="grid split">
          <Panel title="Requirements remaining" sub="Ordered by deadline. A topic allocation alone is not a submission.">
            {outstanding.length === 0 ? <div className="empty"><h3>Nothing outstanding</h3><p>New work from your teachers will appear here.</p></div> : (
              <div className="table-wrap"><table className="table">
                <thead><tr><th>Task</th><th>Deadline</th><th>Status</th><th className="tight" /></tr></thead>
                <tbody>{outstanding.map((t) => (
                  <tr key={t.id}>
                    <td><Link to={`/tasks/${t.id}`}>{t.title}</Link><div className="sub">{t.subject_code} · {TYPE_LABEL[t.type]}{t.my?.topic ? ` · ${t.my.topic.title}` : ''}</div></td>
                    <td><Deadline t={t} /></td>
                    <td><Badge status={t.my!.status} /></td>
                    <td className="tight">{t.paper_file_id && <a className="btn sm" href={downloadUrl(t.paper_file_id)} aria-label={`Download question paper for ${t.title}`}><Download /></a>}</td>
                  </tr>
                ))}</tbody>
              </table></div>
            )}
          </Panel>
          <div className="stack">
            <Panel title="Recent notifications" actions={<Link className="btn sm ghost" to="/notifications">All</Link>}>
              {notes.isLoading ? <Loading /> : !notes.data?.notifications.length ? <div className="empty"><p>No notifications yet.</p></div> : notes.data.notifications.map((n) => (
                <Link key={n.id} to={n.link ?? '/notifications'} className={`notif ${n.read_at ? '' : 'unread'}`}>
                  <div className="t">{n.title}</div><div className="w">{fmtRelative(n.created_at)}</div>
                </Link>
              ))}
            </Panel>
            <Panel title="Latest marks" actions={<Link className="btn sm ghost" to="/marks">All marks</Link>}>
              {marks.length === 0 ? <div className="empty"><p>No marks have been finalized yet.</p></div> : (
                <div className="table-wrap"><table className="table"><tbody>
                  {marks.slice(0, 5).map((t) => <tr key={t.id}><td><Link to={`/tasks/${t.id}`}>{t.title}</Link><div className="sub">{t.subject_code}</div></td><td className="num nowrap"><strong>{t.my!.mark!.finalScore}</strong> / {t.max_marks}</td></tr>)}
                </tbody></table></div>
              )}
            </Panel>
          </div>
        </div>
      </div>
    </>
  );
}

export function StudentSubjectsPage() {
  const q = useApi<{ subjects: any[] }>('/me/subjects');
  return (
    <>
      <PageHeader title="My subjects" sub="Subjects offered to your class this semester." />
      <Panel>
        {q.isLoading ? <Loading /> : q.error ? <ErrorState error={q.error} retry={q.refetch} /> : !q.data!.subjects.length ? <div className="empty"><h3>No subjects</h3><p>You are not enrolled in a class with subjects yet.</p></div> : (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>Code</th><th>Subject</th><th>Teacher(s)</th><th className="num">Open tasks</th><th className="num">All tasks</th><th className="tight" /></tr></thead>
            <tbody>{q.data!.subjects.map((s) => (
              <tr key={s.class_subject_id}>
                <td className="nowrap">{s.code}</td><td>{s.name}<div className="sub">{s.class_label}</div></td>
                <td className="small">{s.teachers.join(', ') || <span className="faint">Not assigned</span>}</td>
                <td className="num">{s.open_count}</td><td className="num">{s.task_count}</td>
                <td className="tight"><Link className="btn sm" to="/tasks">View work</Link></td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </Panel>
    </>
  );
}

export function StudentSubmissionsPage() {
  const subs = useApi<{ submissions: any[] }>('/me/submissions');
  const tasks = useStudentTasks();
  const physical = (tasks.data?.tasks ?? []).filter((t) => t.type !== 'ppt' && t.status !== 'draft');
  return (
    <>
      <PageHeader title="My submissions" sub="Receipts for every digital upload made for you or your group, and the physical collection record for assignments and records." />
      <div className="stack">
        <Panel title="Digital uploads (PPT)">
          {subs.isLoading ? <Loading /> : subs.error ? <ErrorState error={subs.error} /> : !subs.data!.submissions.length ? <div className="empty"><p>No uploads yet.</p></div> : (
            <div className="table-wrap"><table className="table">
              <thead><tr><th>Task</th><th>Version</th><th>Submitted</th><th>By</th><th>File / checksum</th><th className="tight" /></tr></thead>
              <tbody>{subs.data!.submissions.map((s) => (
                <tr key={`${s.task_id}-${s.version_no}`}>
                  <td><Link to={`/tasks/${s.task_id}`}>{s.task_title}</Link><div className="sub">{s.subject_code}{s.ppt_mode === 'group' ? ` · Group ${s.group_label}` : ''}{s.topic_title ? ` · ${s.topic_title}` : ''}</div></td>
                  <td>v{s.version_no}{s.is_correction && <div className="sub">correction</div>}</td>
                  <td className="nowrap">{fmtDateTime(s.submitted_at)}{s.is_late && <div><Badge tone="warning" label="Late" /></div>}</td>
                  <td>{s.uploaded_by_name}{s.on_behalf && <div className="sub">CR, on behalf</div>}</td>
                  <td style={{ overflowWrap: 'anywhere' }}>{s.safe_name}<div className="sub mono" title={s.sha256}>{fmtBytes(s.size_bytes)} · {s.sha256.slice(0, 16)}…</div></td>
                  <td className="tight"><a className="btn sm" href={downloadUrl(s.file_id)} aria-label={`Download ${s.safe_name}`}><Download /></a></td>
                </tr>
              ))}</tbody>
            </table></div>
          )}
        </Panel>
        <Panel title="Physical collection status" sub="Work counts as submitted only once your CR records the collection.">
          {tasks.isLoading ? <Loading /> : tasks.error ? <ErrorState error={tasks.error} /> : !physical.length ? <div className="empty"><p>No assignments or records yet.</p></div> : (
            <div className="table-wrap"><table className="table">
              <thead><tr><th>Task</th><th>Deadline</th><th>Status</th><th>Collected</th></tr></thead>
              <tbody>{physical.map((t) => (
                <tr key={t.id}>
                  <td><Link to={`/tasks/${t.id}`}>{t.title}</Link><div className="sub">{t.subject_code} · {TYPE_LABEL[t.type]}</div></td>
                  <td><Deadline t={t} /></td>
                  <td>{t.status === 'cancelled' ? <Badge status="cancelled" /> : t.my ? <Badge status={t.my.status} /> : '—'}
                    {t.my?.collection?.correctionReason && t.my.status === 'correction_required' && <div className="sub">{t.my.collection.correctionReason}</div>}</td>
                  <td className="nowrap small">{t.my?.collection?.collectedAt ? <>{fmtDateTime(t.my.collection.collectedAt)}{t.my.collection.isLate && <div><Badge tone="warning" label="Late" /></div>}</> : '—'}</td>
                </tr>
              ))}</tbody>
            </table></div>
          )}
        </Panel>
      </div>
    </>
  );
}

export function StudentMarksPage() {
  const q = useApi<{ marks: any[] }>('/me/marks');
  const total = (q.data?.marks ?? []).reduce((a, m) => ({ got: a.got + Number(m.mark.finalScore), max: a.max + Number(m.task?.max_marks ?? 0) }), { got: 0, max: 0 });
  return (
    <>
      <PageHeader title="Marks & feedback" sub="Only finalized marks are shown. Draft and reviewed marks stay with your teachers until they are finalized." />
      <Panel title={q.data?.marks.length ? `${q.data.marks.length} finalized mark(s) · ${Math.round(total.got * 100) / 100} / ${total.max} overall` : undefined}>
        {q.isLoading ? <Loading /> : q.error ? <ErrorState error={q.error} retry={q.refetch} /> : !q.data!.marks.length ? <div className="empty"><h3>No marks yet</h3><p>You will be notified when a teacher publishes marks.</p></div> : (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>Task</th><th className="num">Score</th><th className="num">Late penalty</th><th>Feedback</th><th>Finalized</th></tr></thead>
            <tbody>{q.data!.marks.map((m) => (
              <tr key={m.taskId}>
                <td><Link to={`/tasks/${m.taskId}`}>{m.task?.title}</Link><div className="sub">{m.task?.subject_code} · {TYPE_LABEL[m.task?.type]}</div></td>
                <td className="num nowrap"><strong>{m.mark.finalScore}</strong> / {m.task?.max_marks}{Number(m.mark.penaltyPercent) > 0 && <div className="sub">raw {m.mark.rawScore}</div>}</td>
                <td className="num">{Number(m.mark.penaltyPercent) > 0 ? `${m.mark.penaltyPercent}%` : '—'}</td>
                <td className="small">{m.mark.feedback || <span className="faint">—</span>}</td>
                <td className="nowrap small">{fmtDateTime(m.mark.finalizedAt)}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </Panel>
    </>
  );
}
