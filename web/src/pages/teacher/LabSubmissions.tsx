import { ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useApi } from '../../api';
import { MARK_STATUS, WORK, fmtShort, plural } from '../../format';
import { Empty, ErrorState, Loading, Pill, Section, Segment } from '../../ui';
import { Stat } from '../../ui/dash';

type Filter = 'review' | 'returned' | 'approved' | 'working' | 'none' | 'all';

/** Every student's progress on the practical, with the ones waiting for review first. */
export function LabSubmissions({ detail }: { detail: any }) {
  const t = detail.task;
  const q = useApi<any>(`/tasks/${t.id}/lab`);
  const [filter, setFilter] = useState<Filter>('review');
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState error={q.error} retry={q.refetch} />;
  const { students, stepsTotal } = q.data;
  const of = (f: Filter) => students.filter((s: any) =>
    f === 'review' ? s.lab_status === 'submitted' : f === 'returned' ? s.lab_status === 'returned' : f === 'approved' ? s.lab_status === 'approved'
      : f === 'working' ? s.lab_status === 'in_progress' : f === 'none' ? !s.lab_status : true);
  const n = (f: Filter) => of(f).length;
  const shown = of(filter);
  const next = of('review')[0];
  const received = students.filter((s: any) => s.lab_status && s.lab_status !== 'in_progress').length;

  return (
    <div className="stack">
      <div className="stats lab-stats">
        <Stat tilt label="Waiting for review" value={n('review')} meter={[n('review'), Math.max(students.length, 1)]}
          pill={{ text: next ? 'Oldest first below' : 'All reviewed' }} />
        <Stat label="Submitted" value={received} suffix={`of ${students.length}`} meter={[received, students.length]} dotColor="var(--violet-2)"
          pill={{ text: `${students.filter((s: any) => s.lab_late).length} late`, tone: 'warn' }} />
        <Stat label="Approved" value={n('approved')} meter={[n('approved'), Math.max(students.length, 1)]} dotColor="var(--ok)"
          pill={{ text: `${n('returned')} sent back`, tone: n('returned') ? 'warn' : 'ok' }} />
        <Stat label="Not started" value={n('none')} meter={[n('none'), Math.max(students.length, 1)]} dotColor="var(--text-3)"
          pill={{ text: `${n('working')} working on it`, tone: 'info' }} />
      </div>

      <Section>
        <div className="toolbar">
          <Segment<Filter> label="Show" value={filter} onChange={setFilter} options={[
            ['review', `To review (${n('review')})`], ['returned', `Sent back (${n('returned')})`], ['approved', `Approved (${n('approved')})`],
            ['working', `In progress (${n('working')})`], ['none', `Not started (${n('none')})`], ['all', 'All'],
          ]} />
          {next && <Link to={`/manage/${t.id}/lab/${next.work_id}`} className="btn primary small" style={{ marginLeft: 'auto' }}>Review next</Link>}
        </div>
        {shown.length === 0 ? <Empty title={filter === 'review' ? 'Nothing waiting for review' : 'No students here'}>{filter === 'review' ? 'Submitted practicals show up here.' : undefined}</Empty> : (
          <ul className="list">
            {shown.map((s: any) => {
              const w = WORK[s.display_status] ?? { label: s.display_status, tone: '' };
              const ms = s.mark_status ? MARK_STATUS[s.mark_status] : null;
              const meta = [
                s.roll_number,
                s.lab_status ? `${s.steps_complete}/${stepsTotal} steps · ${plural(s.screenshots, 'screenshot')}` : null,
                s.lab_submitted_at ? `submitted ${fmtShort(s.lab_submitted_at)}${s.lab_late ? ' (late)' : ''}` : null,
                s.attempt > 1 ? `attempt ${s.attempt}` : null,
              ].filter(Boolean).join(' · ');
              const body = (
                <>
                  <div className="item-main"><div className="item-title">{s.student_name}</div><div className="item-meta">{meta}</div></div>
                  <div className="item-side">
                    {ms && <span className="small muted nowrap">{s.final_score ?? s.raw_score}/{t.max_marks} · {ms.label}</span>}
                    <Pill tone={w.tone}>{s.lab_status === 'in_progress' ? 'In progress' : w.label}</Pill>
                    {s.work_id && <ChevronRight className="chevron" />}
                  </div>
                </>
              );
              return <li key={s.enrollment_id}>{s.work_id ? <Link to={`/manage/${t.id}/lab/${s.work_id}`} className="item wrap">{body}</Link> : <div className="item wrap">{body}</div>}</li>;
            })}
          </ul>
        )}
      </Section>
    </div>
  );
}
