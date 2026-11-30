import { useEffect, useMemo, useState } from 'react';
import { api, useAction, useApi } from '../../api';
import { MARK_STATUS, WORK, fmtShort, plural } from '../../format';
import { Button, Confirm, Dialog, Empty, ErrorState, Errors, Field, Loading, Pill, Section, Segment, useToast } from '../../ui';

type Filter = 'todo' | 'draft' | 'reviewed' | 'finalized' | 'all';
interface Edit { score: string; feedback: string }
const afterPenalty = (raw: number, pct: number) => Math.round(raw * (100 - pct)) / 100;

export function MarksStep({ detail }: { detail: any }) {
  const t = detail.task;
  const toast = useToast();
  const q = useApi<any>(`/tasks/${t.id}/marks`);
  const inv = ['/tasks'];
  const save = useAction((entries: any[]) => api.put(`/tasks/${t.id}/marks`, { entries }), inv);
  const review = useAction((ids: string[]) => api.post(`/tasks/${t.id}/marks/review`, { enrollmentIds: ids }), inv);
  const finalize = useAction((ids: string[]) => api.post(`/tasks/${t.id}/marks/finalize`, { enrollmentIds: ids }), inv);
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const [filter, setFilter] = useState<Filter>('todo');
  const [openFeedback, setOpenFeedback] = useState<string | null>(null);
  const [confirmFinal, setConfirmFinal] = useState(false);
  const [correcting, setCorrecting] = useState<any>(null);
  useEffect(() => setEdits({}), [q.data]);

  const rows: any[] = q.data?.rows ?? [];
  const counts = useMemo(() => ({
    todo: rows.filter((r) => !r.mark_status && r.gradable).length,
    draft: rows.filter((r) => r.mark_status === 'draft').length,
    reviewed: rows.filter((r) => r.mark_status === 'reviewed').length,
    finalized: rows.filter((r) => r.mark_status === 'finalized').length,
  }), [rows]);
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState error={q.error} retry={q.refetch} />;
  const p = q.data.perms as { grade: boolean; review: boolean; finalize: boolean };
  const max = Number(q.data.task.max_marks);
  const shown = rows.filter((r) => (filter === 'todo' ? !r.mark_status && r.gradable : filter === 'all' ? true : r.mark_status === filter));
  const value = (r: any): Edit => edits[r.enrollment_id] ?? { score: r.raw_score === null || r.raw_score === undefined ? '' : String(r.raw_score), feedback: r.feedback ?? '' };
  const changed = Object.entries(edits).filter(([id, e]) => {
    const r = rows.find((x) => x.enrollment_id === id);
    return r && (e.score !== (r.raw_score ?? '').toString() || e.feedback !== (r.feedback ?? ''));
  });
  const bad = changed.some(([, e]) => e.score !== '' && (isNaN(Number(e.score)) || Number(e.score) < 0 || Number(e.score) > max));
  const toReview = rows.filter((r) => r.mark_status === 'draft' && r.raw_score !== null);
  const toFinal = rows.filter((r) => r.mark_status === 'reviewed');

  const filters: [Filter, string][] = [
    ['todo', `To mark (${counts.todo})`], ['draft', `Saved (${counts.draft})`], ['reviewed', `Reviewed (${counts.reviewed})`], ['finalized', `Final (${counts.finalized})`], ['all', 'All'],
  ];

  return (
    <div className="stack">
      <div className="note">
        {p.grade ? 'Enter marks and save. Then mark them reviewed, and ' : 'Marks are entered by the subject teacher. '}
        {p.finalize ? 'finalise them.' : 'the class teacher finalises them.'} Marks are visible to teachers only — students never see them.
        {t.late_policy !== 'no_penalty' && ' Late deductions are applied automatically.'}
      </div>

      {(toReview.length > 0 || toFinal.length > 0) && changed.length === 0 && (
        <div className="actions">
          {p.review && toReview.length > 0 && <Button busy={review.isPending} onClick={() => review.mutate(toReview.map((r) => r.enrollment_id), { onSuccess: () => toast.ok(`${plural(toReview.length, 'mark')} reviewed`), onError: toast.error })}>Mark {plural(toReview.length, 'saved mark')} reviewed</Button>}
          {p.finalize && toFinal.length > 0 && <Button className="primary" onClick={() => setConfirmFinal(true)}>Finalise {plural(toFinal.length, 'mark')}</Button>}
        </div>
      )}
      <Errors error={save.error ?? finalize.error} />

      <Section>
        <div className="toolbar"><Segment<Filter> label="Show" value={filter} onChange={setFilter} options={filters} /></div>
        {shown.length === 0 ? <Empty title={filter === 'todo' ? 'Nothing waiting to be marked' : 'No students here'}>{filter === 'todo' ? 'Work shows up here once it has been handed in or uploaded.' : undefined}</Empty> : (
          <ul className="list">
            {shown.map((r) => {
              const v = value(r);
              const final = r.mark_status === 'finalized';
              const editable = p.grade && !final;
              const pen = Number(r.mark_id ? r.penalty_percent : r.suggested_penalty_percent);
              const raw = v.score === '' ? null : Number(v.score);
              const invalid = raw !== null && (isNaN(raw) || raw < 0 || raw > max);
              const work = WORK[r.work_status] ?? { label: r.work_status, tone: '' };
              const ms = r.mark_status ? MARK_STATUS[r.mark_status] : null;
              return (
                <li key={r.enrollment_id}>
                  <div className="item">
                    <div className="item-main">
                      <div className="item-title">{r.student_name}</div>
                      <div className="item-meta">
                        {r.roll_number}{r.group_label && t.ppt_mode === 'group' ? ` · ${r.group_label}` : ''} · {work.label}
                        {pen > 0 ? ` · −${pen}% late` : ''}{r.is_proposed_zero ? ' · nothing handed in, 0 suggested' : ''}
                        {!r.gradable && editable ? ' · only 0 allowed' : ''}
                      </div>
                      {editable && <button className="btn quiet small" style={{ paddingLeft: 0, minHeight: 30 }} onClick={() => setOpenFeedback(openFeedback === r.enrollment_id ? null : r.enrollment_id)}>{v.feedback ? 'Edit note' : 'Add note'}</button>}
                    </div>
                    <div className="item-side stack-sm">
                      {editable ? (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <input className="input compact" style={{ width: 72, textAlign: 'right' }} inputMode="decimal" value={v.score} aria-invalid={invalid}
                            aria-label={`Marks for ${r.student_name}`} onChange={(e) => setEdits({ ...edits, [r.enrollment_id]: { ...v, score: e.target.value } })} />
                          <span className="muted small">/ {max}</span>
                        </div>
                      ) : <strong className="nowrap">{r.final_score ?? '—'} / {max}</strong>}
                      <span className="small muted nowrap">{raw !== null && !invalid && pen > 0 ? `= ${afterPenalty(raw, pen)} after deduction` : ms ? <Pill tone={ms.tone}>{ms.label}</Pill> : null}</span>
                      {final && p.finalize && <button className="btn small quiet" onClick={() => setCorrecting(r)}>Correct</button>}
                    </div>
                  </div>
                  {openFeedback === r.enrollment_id && editable && (
                    <div style={{ padding: '8px 0 4px' }}>
                      <textarea className="textarea" style={{ minHeight: 64 }} placeholder="Note for teachers (students don’t see marks or this note)" value={v.feedback} aria-label={`Note for ${r.student_name}`}
                        onChange={(e) => setEdits({ ...edits, [r.enrollment_id]: { ...v, feedback: e.target.value } })} />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {changed.length > 0 && (
          <div className="sticky-bar">
            <div className="actions">
              <Button className="primary" busy={save.isPending} disabled={bad} onClick={() => save.mutate(changed.map(([id, e]) => ({ enrollmentId: id, rawScore: e.score === '' ? null : Number(e.score), feedback: e.feedback })), {
                onSuccess: (r: any) => toast.ok(`Saved ${plural(r.saved, 'mark')}`),
              })}>Save {plural(changed.length, 'change')}</Button>
              <button className="btn quiet" onClick={() => setEdits({})}>Discard</button>
              {bad && <span className="small" style={{ color: 'var(--bad)' }}>Marks must be between 0 and {max}.</span>}
            </div>
          </div>
        )}
      </Section>

      <Confirm open={confirmFinal} onClose={() => setConfirmFinal(false)} title={`Finalise ${plural(toFinal.length, 'mark')}?`} confirm="Finalise" busy={finalize.isPending}
        text={`Students will see these marks. After this, a mark can only be changed with a reason.${toFinal.some((r) => r.is_proposed_zero) ? ` This includes ${plural(toFinal.filter((r) => r.is_proposed_zero).length, 'zero')} for work never handed in.` : ''}`}
        onConfirm={() => finalize.mutate(toFinal.map((r) => r.enrollment_id), { onSuccess: () => { setConfirmFinal(false); toast.ok('Marks released to students'); }, onError: () => setConfirmFinal(false) })} />
      {correcting && <CorrectDialog row={correcting} max={max} onClose={() => setCorrecting(null)} />}
    </div>
  );
}

function CorrectDialog({ row, max, onClose }: { row: any; max: number; onClose: () => void }) {
  const toast = useToast();
  const [score, setScore] = useState(String(row.raw_score));
  const [feedback, setFeedback] = useState(row.feedback ?? '');
  const [reason, setReason] = useState('');
  const history = useApi<{ revisions: any[] }>(`/marks/${row.mark_id}/history`);
  const correct = useAction(() => api.post(`/marks/${row.mark_id}/correct`, { rawScore: Number(score), feedback, reason }), ['/tasks']);
  const n = Number(score);
  const invalid = score === '' || isNaN(n) || n < 0 || n > max;
  return (
    <Dialog open onClose={onClose} title={`Correct ${row.student_name}’s mark`} footer={<>
      <button className="btn" onClick={onClose}>Cancel</button>
      <Button className="primary" busy={correct.isPending} disabled={invalid || reason.trim().length < 5} onClick={() => correct.mutate(undefined, { onSuccess: () => { toast.ok('Corrected. The student was told.'); onClose(); } })}>Save correction</Button>
    </>}>
      <Errors error={correct.error} />
      <p className="muted">Currently {row.final_score} / {max}. The old and new marks and your reason are kept.</p>
      <Field label={`New mark (out of ${max})`} error={invalid && score !== '' ? `Between 0 and ${max}` : undefined}>{(id) => <input id={id} className="input" inputMode="decimal" value={score} onChange={(e) => setScore(e.target.value)} />}</Field>
      <Field label="Feedback">{(id) => <textarea id={id} className="textarea" value={feedback} onChange={(e) => setFeedback(e.target.value)} />}</Field>
      <Field label="Reason for the correction">{(id) => <textarea id={id} className="textarea" value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>
      {(history.data?.revisions.length ?? 0) > 0 && (
        <details className="more"><summary>History</summary>
          {history.data!.revisions.map((h, i) => <div key={i} className="small" style={{ padding: '4px 0' }}>{fmtShort(h.created_at)} · {h.actor_name ?? 'System'}: {h.action}{h.prev_raw_score !== h.new_raw_score ? ` ${h.prev_raw_score ?? '—'} → ${h.new_raw_score}` : ''}{h.reason ? ` (${h.reason})` : ''}</div>)}
        </details>
      )}
    </Dialog>
  );
}
