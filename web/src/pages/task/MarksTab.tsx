import { BadgeCheck, History, Lock, Save } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { api, useAction, useApi } from '../../api';
import { Badge, Button, ConfirmDialog, Dialog, ErrorList, ErrorState, Field, Loading, Panel, useToast } from '../../components/ui';
import { fmtDateTime } from '../../format';
import type { TaskDetail } from '../TaskDetailPage';

interface Edit { score: string; feedback: string }

const preview = (raw: number, penalty: number) => Math.round(raw * (100 - penalty)) / 100;

export function MarksTab({ detail }: { detail: TaskDetail }) {
  const { task } = detail;
  const toast = useToast();
  const q = useApi<{ rows: any[]; perms: { grade: boolean; review: boolean; finalize: boolean }; task: any }>(`/tasks/${task.id}/marks`);
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState('');
  const [confirmFinalize, setConfirmFinalize] = useState(false);
  const [correcting, setCorrecting] = useState<any>(null);
  const [historyOf, setHistoryOf] = useState<any>(null);
  const inv = [`/tasks/${task.id}`, '/tasks'];
  const save = useAction((entries: any[]) => api.put(`/tasks/${task.id}/marks`, { entries }), inv);
  const review = useAction((ids: string[]) => api.post(`/tasks/${task.id}/marks/review`, { enrollmentIds: ids }), inv);
  const finalize = useAction((ids: string[]) => api.post(`/tasks/${task.id}/marks/finalize`, { enrollmentIds: ids }), inv);
  useEffect(() => { setEdits({}); }, [q.data]);

  const rows = useMemo(() => (q.data?.rows ?? []).filter((r) => {
    if (!filter) return true;
    if (filter === 'ungraded') return !r.mark_status && r.gradable;
    if (filter === 'not_received') return !r.gradable;
    if (filter === 'proposed_zero') return r.is_proposed_zero;
    return r.mark_status === filter;
  }), [q.data, filter]);

  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState error={q.error} retry={q.refetch} />;
  const { perms } = q.data!;
  const max = Number(q.data!.task.max_marks);
  const all = q.data!.rows;
  const changed = Object.entries(edits).filter(([id, e]) => {
    const r = all.find((x) => x.enrollment_id === id);
    return r && (e.score !== (r.raw_score ?? '').toString() || e.feedback !== (r.feedback ?? ''));
  });
  const invalid = changed.find(([, e]) => e.score !== '' && (isNaN(Number(e.score)) || Number(e.score) < 0 || Number(e.score) > max));
  const sel = all.filter((r) => selected.has(r.enrollment_id));
  const reviewable = sel.filter((r) => r.mark_status === 'draft' && r.raw_score !== null);
  const finalizable = sel.filter((r) => r.mark_status === 'reviewed');
  const counts = {
    ungraded: all.filter((r) => !r.mark_status && r.gradable).length,
    draft: all.filter((r) => r.mark_status === 'draft').length,
    reviewed: all.filter((r) => r.mark_status === 'reviewed').length,
    finalized: all.filter((r) => r.mark_status === 'finalized').length,
    proposed_zero: all.filter((r) => r.is_proposed_zero).length,
  };
  const value = (r: any): Edit => edits[r.enrollment_id] ?? { score: r.raw_score === null || r.raw_score === undefined ? '' : String(r.raw_score), feedback: r.feedback ?? '' };
  const setEdit = (r: any, patch: Partial<Edit>) => setEdits((e) => ({ ...e, [r.enrollment_id]: { ...value(r), ...patch } }));

  const saveAll = () => save.mutate(changed.map(([id, e]) => ({ enrollmentId: id, rawScore: e.score === '' ? null : Number(e.score), feedback: e.feedback })), {
    onSuccess: (r: any) => toast.success(`Saved ${r.saved} draft mark(s)`),
  });

  return (
    <>
      <div className="figures" style={{ marginBottom: 16 }}>
        <div className="figure"><div className="label">Awaiting grading</div><div className="value">{counts.ungraded}</div><div className="hint">work received, no mark</div></div>
        <div className="figure"><div className="label">Draft</div><div className="value">{counts.draft}</div>{counts.proposed_zero > 0 && <div className="hint">{counts.proposed_zero} proposed zero(s)</div>}</div>
        <div className="figure"><div className="label">Reviewed</div><div className="value">{counts.reviewed}</div><div className="hint">awaiting finalization</div></div>
        <div className="figure"><div className="label">Finalized</div><div className="value">{counts.finalized}</div><div className="hint">visible to students</div></div>
      </div>
      {(save.error || review.error || finalize.error) && <div style={{ marginBottom: 16 }}><ErrorList error={save.error ?? review.error ?? finalize.error} /></div>}
      <Panel title="Marks" sub={<>Out of {max}. {q.data!.task.late_policy !== 'no_penalty' && 'Late penalties are applied automatically from the recorded submission time.'} Stages: draft → reviewed → finalized. Students only see finalized marks.</>}>
        <div className="toolbar">
          <select className="select" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter">
            <option value="">All students ({all.length})</option>
            <option value="ungraded">Awaiting grading ({counts.ungraded})</option>
            <option value="draft">Draft ({counts.draft})</option>
            <option value="proposed_zero">Proposed zero ({counts.proposed_zero})</option>
            <option value="reviewed">Reviewed ({counts.reviewed})</option>
            <option value="finalized">Finalized ({counts.finalized})</option>
            <option value="not_received">Work not received</option>
          </select>
          <div className="grow" />
          {perms.grade && <Button className="primary sm" busy={save.isPending} disabled={!changed.length || !!invalid} onClick={saveAll}><Save /> Save {changed.length || ''} draft{changed.length === 1 ? '' : 's'}</Button>}
          {perms.review && <Button className="sm" busy={review.isPending} disabled={!reviewable.length || changed.length > 0} onClick={() => review.mutate(reviewable.map((r) => r.enrollment_id), { onSuccess: () => { setSelected(new Set()); toast.success(`${reviewable.length} mark(s) reviewed`); } })}><BadgeCheck /> Mark reviewed ({reviewable.length})</Button>}
          {perms.finalize && <Button className="sm" disabled={!finalizable.length || changed.length > 0} onClick={() => setConfirmFinalize(true)}><Lock /> Finalize ({finalizable.length})</Button>}
        </div>
        {invalid && <div className="notice danger" style={{ margin: 12 }}>Scores must be between 0 and {max}.</div>}
        <div className="table-wrap" style={{ maxHeight: 660 }}><table className="table">
          <thead><tr>
            <th className="tight"><input type="checkbox" aria-label="Select all" checked={rows.length > 0 && rows.every((r) => selected.has(r.enrollment_id))} onChange={(e) => setSelected(e.target.checked ? new Set(rows.map((r) => r.enrollment_id)) : new Set())} /></th>
            <th>Student</th><th>Work</th><th className="num">Penalty</th><th style={{ width: 100 }}>Score</th><th className="num">Final</th><th>Feedback</th><th>Stage</th><th className="tight" />
          </tr></thead>
          <tbody>{rows.map((r) => {
            const v = value(r);
            const finalized = r.mark_status === 'finalized';
            const editable = perms.grade && !finalized;
            const raw = v.score === '' ? null : Number(v.score);
            const pen = Number(r.mark_id ? r.penalty_percent : r.suggested_penalty_percent);
            return (
              <tr key={r.enrollment_id} className={selected.has(r.enrollment_id) ? 'selected' : ''}>
                <td className="tight"><input type="checkbox" aria-label={`Select ${r.roll_number}`} checked={selected.has(r.enrollment_id)} onChange={() => setSelected((s) => { const n = new Set(s); if (n.has(r.enrollment_id)) n.delete(r.enrollment_id); else n.add(r.enrollment_id); return n; })} /></td>
                <td>{r.student_name}<div className="sub">{r.roll_number}{r.group_label && task.ppt_mode === 'group' ? ` · ${r.group_label}` : ''}</div></td>
                <td><Badge status={r.work_status} />{!r.gradable && editable && <div className="sub">only 0 allowed</div>}</td>
                <td className="num small">{pen ? `${pen}%` : '—'}</td>
                <td>{editable ? <input className="input sm" style={{ width: 72 }} inputMode="decimal" value={v.score} aria-label={`Score for ${r.roll_number}`} aria-invalid={raw !== null && (isNaN(raw) || raw < 0 || raw > max)} onChange={(e) => setEdit(r, { score: e.target.value })} /> : <span>{r.raw_score ?? '—'}</span>}</td>
                <td className="num">{raw !== null && !isNaN(raw) ? preview(raw, pen) : '—'}</td>
                <td style={{ minWidth: 180 }}>{editable ? <input className="input sm" value={v.feedback} aria-label={`Feedback for ${r.roll_number}`} onChange={(e) => setEdit(r, { feedback: e.target.value })} maxLength={2000} /> : <span className="small">{r.feedback}</span>}</td>
                <td>{r.mark_status ? <Badge status={r.mark_status} /> : <span className="faint small">—</span>}{r.is_proposed_zero && <div className="sub warning-text">proposed zero</div>}
                  {finalized && <div className="sub">by {r.finalized_by_name}</div>}</td>
                <td className="tight"><div className="row nowrap">
                  {finalized && perms.finalize && <button className="btn sm" onClick={() => setCorrecting(r)}>Correct</button>}
                  {r.mark_id && <button className="btn sm ghost" aria-label={`Mark history for ${r.roll_number}`} onClick={() => setHistoryOf(r)}><History /></button>}
                </div></td>
              </tr>
            );
          })}</tbody>
        </table></div>
      </Panel>
      <ConfirmDialog open={confirmFinalize} onClose={() => setConfirmFinalize(false)} title={`Finalize ${finalizable.length} mark(s)`} confirmLabel="Finalize" busy={finalize.isPending}
        body={<>Finalized marks are published to students and can afterwards only be changed through a correction with a recorded reason.{finalizable.some((r) => r.is_proposed_zero) && <div className="warning-text" style={{ marginTop: 6 }}>This includes {finalizable.filter((r) => r.is_proposed_zero).length} proposed zero(s) for non-submission.</div>}</>}
        onConfirm={() => finalize.mutate(finalizable.map((r) => r.enrollment_id), { onSuccess: () => { setConfirmFinalize(false); setSelected(new Set()); toast.success('Marks finalized and published'); }, onError: () => setConfirmFinalize(false) })} />
      {correcting && <CorrectDialog row={correcting} max={max} taskId={task.id} onClose={() => setCorrecting(null)} />}
      {historyOf && <MarkHistory row={historyOf} onClose={() => setHistoryOf(null)} />}
    </>
  );
}

function CorrectDialog({ row, max, taskId, onClose }: { row: any; max: number; taskId: string; onClose: () => void }) {
  const toast = useToast();
  const [score, setScore] = useState(String(row.raw_score));
  const [feedback, setFeedback] = useState(row.feedback ?? '');
  const [reason, setReason] = useState('');
  const correct = useAction(() => api.post(`/marks/${row.mark_id}/correct`, { rawScore: Number(score), feedback, reason }), [`/tasks/${taskId}`]);
  const n = Number(score);
  const bad = score === '' || isNaN(n) || n < 0 || n > max;
  return (
    <Dialog open onClose={onClose} title={`Correct finalized mark — ${row.roll_number}`} footer={
      <><button className="btn" onClick={onClose}>Cancel</button><Button className="primary" busy={correct.isPending} disabled={bad || reason.trim().length < 5} onClick={() => correct.mutate(undefined, { onSuccess: () => { toast.success('Mark corrected; the student was notified'); onClose(); } })}>Apply correction</Button></>
    }>
      {correct.error && <ErrorList error={correct.error} />}
      <p className="muted">Current: {row.raw_score} raw → {row.final_score} final. The previous value, new value, your name and reason are kept permanently.</p>
      <div className="form-grid">
        <Field label={`Corrected score (0–${max})`} error={bad && score !== '' ? `Enter a value between 0 and ${max}` : undefined}>{(id) => <input id={id} className="input" inputMode="decimal" value={score} onChange={(e) => setScore(e.target.value)} />}</Field>
        <Field label="Final after penalty">{() => <div className="input" style={{ display: 'flex', alignItems: 'center' }}>{bad ? '—' : preview(n, Number(row.penalty_percent))}</div>}</Field>
      </div>
      <Field label="Feedback">{(id) => <textarea id={id} className="textarea" value={feedback} onChange={(e) => setFeedback(e.target.value)} />}</Field>
      <Field label="Reason for correction" hint="At least 5 characters.">{(id) => <textarea id={id} className="textarea" value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>
    </Dialog>
  );
}

function MarkHistory({ row, onClose }: { row: any; onClose: () => void }) {
  const q = useApi<{ revisions: any[] }>(`/marks/${row.mark_id}/history`);
  return (
    <Dialog open onClose={onClose} title={`Mark history — ${row.roll_number} ${row.student_name}`}>
      {q.isLoading ? <Loading /> : q.error ? <ErrorState error={q.error} /> : (
        <ul className="timeline">{q.data!.revisions.map((r, i) => (
          <li key={i}>
            <div><strong>{r.action.replace('_', ' ')}</strong> · {r.prev_status ?? '—'} → {r.new_status}</div>
            {(r.prev_raw_score !== r.new_raw_score) && <div className="small">Score {r.prev_raw_score ?? '—'} → {r.new_raw_score ?? '—'} (final {r.prev_final_score ?? '—'} → {r.new_final_score ?? '—'})</div>}
            {r.reason && <div className="small muted">Reason: {r.reason}</div>}
            <div className="when">{r.actor_name ?? 'System'} ({r.actor_role.replace('_', ' ')}) · {fmtDateTime(r.created_at)}</div>
          </li>
        ))}</ul>
      )}
    </Dialog>
  );
}
