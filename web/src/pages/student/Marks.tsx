import { Link } from 'react-router-dom';
import { useApi } from '../../api';
import { TYPE_LABEL, fmtShort } from '../../format';
import { Empty, ErrorState, Loading, PageHead, Section } from '../../ui';

export function Marks() {
  const q = useApi<{ marks: any[] }>('/me/marks');
  const marks = q.data?.marks ?? [];
  const bySubject = new Map<string, any[]>();
  for (const m of marks) bySubject.set(m.task.subject_code, [...(bySubject.get(m.task.subject_code) ?? []), m]);

  return (
    <main className="page">
      <PageHead title="Marks" sub="Marks appear here once your teacher finalises them." />
      {q.isLoading ? <Loading /> : q.error ? <ErrorState error={q.error} retry={q.refetch} /> : !marks.length ? (
        <Section><Empty title="No marks yet">You’ll get a notification when marks are released.</Empty></Section>
      ) : [...bySubject.entries()].map(([code, list]) => {
        const got = list.reduce((n, m) => n + Number(m.mark.finalScore), 0);
        const max = list.reduce((n, m) => n + Number(m.task.max_marks), 0);
        return (
          <Section key={code} title={`${code} ${list[0].task.subject_name}`} action={<span className="muted">{Math.round(got * 100) / 100} / {max}</span>}>
            <ul className="list">
              {list.map((m) => (
                <li key={m.taskId}>
                  <Link to={`/task/${m.taskId}`} className="item">
                    <div className="item-main">
                      <div className="item-title">{m.task.title}</div>
                      <div className="item-meta">{TYPE_LABEL[m.task.type]} · {fmtShort(m.mark.finalizedAt)}{Number(m.mark.penaltyPercent) > 0 ? ` · ${m.mark.penaltyPercent}% late deduction` : ''}</div>
                      {m.mark.feedback && <div className="item-meta" style={{ color: 'var(--text-2)' }}>“{m.mark.feedback}”</div>}
                    </div>
                    <div className="item-side"><strong className="nowrap">{m.mark.finalScore} / {m.task.max_marks}</strong></div>
                  </Link>
                </li>
              ))}
            </ul>
          </Section>
        );
      })}
    </main>
  );
}
