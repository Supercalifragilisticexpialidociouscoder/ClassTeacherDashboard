import { CheckCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, useAction, useApi } from '../../api';
import { MARK_STATUS, WORK, fmtDuration, fmtShort } from '../../format';
import { Button, ErrorState, Errors, Field, Loading, PageHead, Pill, useToast } from '../../ui';
import { Expected, ShotGrid, StepBadge } from '../../ui/lab';

const penaltyFor = (t: any, lateSeconds: number) => {
  if (!lateSeconds || t.late_policy === 'no_penalty') return 0;
  const days = Math.ceil(lateSeconds / 86_400);
  return t.late_policy === 'flat_percent' ? Number(t.late_penalty_percent) : Math.min(Number(t.late_penalty_percent) * days, Number(t.late_penalty_cap_percent), 100);
};

/** One student's lab work: look at each step's screenshots, verify steps, then approve or send back. */
export function LabReview() {
  const { id = '', workId = '' } = useParams();
  const navigate = useNavigate();
  const toast = useToast();
  const q = useApi<any>(`/lab-work/${workId}`);
  const [verified, setVerified] = useState<Set<string>>(new Set());
  const [score, setScore] = useState('');
  const [remarks, setRemarks] = useState('');
  const review = useAction((body: any) => api.post(`/lab-work/${workId}/review`, body), ['/tasks', '/lab-work']);
  useEffect(() => {
    if (!q.data) return;
    setVerified(new Set(q.data.steps.filter((s: any) => s.verified).map((s: any) => s.id)));
    setScore(q.data.mark?.raw_score == null ? '' : String(q.data.mark.raw_score));
    setRemarks(q.data.work?.remarks ?? '');
  }, [q.data]);

  if (q.isLoading) return <main className="page wide"><Loading /></main>;
  if (q.error) return <main className="page wide"><ErrorState error={q.error} retry={q.refetch} /></main>;
  const d = q.data;
  const t = d.task;
  const w = d.work;
  const max = Number(t.max_marks);
  const reviewable = d.canReview && w.status !== 'in_progress' && t.status !== 'cancelled';
  const finalMark = d.mark?.status === 'finalized';
  const raw = score === '' ? null : Number(score);
  const badScore = raw !== null && (isNaN(raw) || raw < 0 || raw > max);
  const penalty = penaltyFor(t, w.lateSeconds);
  const unverified = d.steps.length - verified.size;
  const status = w.status === 'in_progress' ? { label: 'In progress', tone: 'info' as const } : WORK[w.status === 'submitted' && w.isLate ? 'late' : w.status] ?? { label: w.status, tone: '' as const };
  const ms = d.mark ? MARK_STATUS[d.mark.status] : null;

  const decide = (decision: 'approved' | 'returned') => review.mutate(
    { decision, verifiedStepIds: [...verified], remarks: remarks.trim(), rawScore: decision === 'approved' && !finalMark ? raw : null },
    {
      onSuccess: () => {
        toast.ok(decision === 'approved' ? `Approved — ${d.student.name} can see it now` : `Sent back to ${d.student.name} with your notes`);
        navigate(d.nextAwaiting ? `/manage/${id}/lab/${d.nextAwaiting}` : `/manage/${id}/work`);
      },
    },
  );
  const toggle = (stepId: string, on: boolean) => { const next = new Set(verified); if (on) next.add(stepId); else next.delete(stepId); setVerified(next); };

  return (
    <main className="page wide">
      <PageHead back={{ to: `/manage/${id}/work`, label: t.title }} title={<>{d.student.name} <span className="muted" style={{ fontWeight: 500 }}>{d.student.rollNumber}</span></>}
        sub={<><Pill tone={status.tone}>{status.label}</Pill>{' '}
          {w.lastSubmittedAt ? `Submitted ${fmtShort(w.lastSubmittedAt)}${w.isLate ? ` · ${fmtDuration(w.lateSeconds)} late` : ''}` : 'Not submitted yet'}{w.attempt > 1 ? ` · attempt ${w.attempt}` : ''}</>}
        actions={d.nextAwaiting && <Link to={`/manage/${id}/lab/${d.nextAwaiting}`} className="btn small">Skip to next ({d.awaitingCount - (w.status === 'submitted' ? 1 : 0)} more waiting)</Link>} />

      <div className="review-grid">
        <ol className="lab-steps">
          {d.steps.map((s: any, i: number) => (
            <li key={s.id} className={`step ${verified.has(s.id) ? 'complete' : ''}`}>
              <div className="step-head">
                <StepBadge n={i + 1} done={verified.has(s.id)} />
                <span className="small muted">Step {i + 1}</span>
                <span className={`small ${s.done ? '' : 'muted'}`} style={{ marginLeft: 'auto' }}>{s.done ? 'Ticked by student' : 'Not ticked'}</span>
              </div>
              <h3>{s.title}</h3>
              <Expected text={s.expected_output} />
              {s.evidence.length ? <ShotGrid shots={s.evidence} caption={`${d.student.name} · step ${i + 1}`} /> : <div className="note warn" style={{ marginTop: 12 }}>No screenshot for this step.</div>}
              {reviewable && (
                <label className="check step-check">
                  <input type="checkbox" checked={verified.has(s.id)} onChange={(e) => toggle(s.id, e.target.checked)} />
                  Verified — the screenshot shows the expected output
                </label>
              )}
            </li>
          ))}
        </ol>

        <aside className="review-side">
          <section className="section">
            <h2>Review</h2>
            <dl className="kv" style={{ marginTop: 14 }}>
              <dt>Steps done</dt><dd>{d.progress.complete} of {d.progress.total}</dd>
              <dt>Screenshots</dt><dd>{d.progress.screenshots}</dd>
              <dt>Verified</dt><dd>{verified.size} of {d.steps.length}</dd>
              <dt>Due</dt><dd>{fmtShort(t.effective_deadline)}</dd>
            </dl>

            {!d.canReview && <div className="note" style={{ marginTop: 16 }}>Only the subject teacher reviews lab work.</div>}
            {d.canReview && w.status === 'in_progress' && <div className="note" style={{ marginTop: 16 }}>{d.student.name} is still working on this ({d.progress.complete} of {d.progress.total} steps). You can review it once it’s submitted.</div>}
            {reviewable && (
              <div className="form" style={{ marginTop: 18 }}>
                <button className="btn small" onClick={() => setVerified(new Set(d.steps.map((s: any) => s.id)))}><CheckCheck /> Verify all steps</button>
                {finalMark ? (
                  <div className="note">Final mark {d.mark.final_score} / {max}. Change it with a correction on the <Link to={`/manage/${id}/marks`}>Marks</Link> tab.</div>
                ) : (
                  <Field label={`Marks out of ${max}`} hint={<>Teachers only — students never see marks.{penalty > 0 && raw !== null && !badScore ? ` Late: −${penalty}% → ${Math.round(raw * (100 - penalty)) / 100}.` : penalty > 0 ? ` A ${penalty}% late deduction will apply.` : ''}</>}
                    error={badScore ? `Enter a number from 0 to ${max}` : undefined}>
                    {(fid) => <input id={fid} className="input" inputMode="decimal" value={score} onChange={(e) => setScore(e.target.value)} placeholder={`0–${max}`} aria-invalid={badScore} />}
                  </Field>
                )}
                {ms && !finalMark && <p className="small muted">Saved as {ms.label.toLowerCase()} mark: {d.mark.final_score} / {max}. Approving again updates it.</p>}
                <Field label="Notes for the student" hint="They see this with your decision.">
                  {(fid) => <textarea id={fid} className="textarea" value={remarks} maxLength={2000} onChange={(e) => setRemarks(e.target.value)} placeholder="What was good, what to fix…" />}
                </Field>
                <Errors error={review.error} />
                {unverified > 0 && <p className="small muted">{unverified} step{unverified === 1 ? ' isn’t' : 's aren’t'} verified. Unverified steps show as “Needs attention” if you send it back.</p>}
                <Button className="primary block" busy={review.isPending && review.variables?.decision === 'approved'} disabled={review.isPending || badScore || (!finalMark && raw === null)}
                  onClick={() => decide('approved')}>{w.status === 'approved' ? 'Update approval' : 'Approve'}</Button>
                <Button className="block" busy={review.isPending && review.variables?.decision === 'returned'} disabled={review.isPending || remarks.trim().length < 3}
                  onClick={() => decide('returned')}>Send back for corrections</Button>
                {remarks.trim().length < 3 && <p className="small muted" style={{ marginTop: -6 }}>To send it back, write what needs fixing.</p>}
              </div>
            )}
          </section>

          {d.history.length > 0 && (
            <section className="section">
              <h2>History</h2>
              <ul className="list" style={{ marginTop: 14 }}>
                {d.history.map((h: any) => (
                  <li key={h.attempt} className="item">
                    <div className="item-main">
                      <div className="item-title">Attempt {h.attempt}</div>
                      <div className="item-meta">{fmtShort(h.submitted_at)}{h.is_late ? ' · late' : ''}{h.reviewed_by_name ? ` · ${h.reviewed_by_name}` : ''}</div>
                      {h.remarks && <div className="quote">“{h.remarks}”</div>}
                    </div>
                    <div className="item-side"><Pill tone={h.decision === 'approved' ? 'ok' : h.decision === 'returned' ? 'warn' : 'info'}>{h.decision === 'approved' ? 'Approved' : h.decision === 'returned' ? 'Sent back' : 'Waiting'}</Pill></div>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </aside>
      </div>
    </main>
  );
}
