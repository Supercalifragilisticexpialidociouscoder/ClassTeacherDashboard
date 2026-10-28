import { CheckCheck, ClipboardCheck, History, RotateCcw, Undo2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { api, useAction, useApi } from '../../api';
import { Badge, ConfirmDialog, Dialog, ErrorList, ErrorState, Loading, Panel, useToast } from '../../components/ui';
import { STATUS, fmtDateTime, fmtDuration } from '../../format';
import type { TaskDetail } from '../TaskDetailPage';

type Action = 'confirm' | 'verify' | 'return' | 'undo_collection' | 'undo_check';

const ACTIONS: Record<Action, { label: string; needsReason: boolean; describe: string }> = {
  confirm: { label: 'Confirm collected', needsReason: false, describe: 'Records that you physically received the work, with your name and the current server time.' },
  verify: { label: 'Mark checked', needsReason: false, describe: 'Records your initial check; the work moves to the teacher’s review queue.' },
  return: { label: 'Return for correction', needsReason: true, describe: 'The student is notified with your reason and must hand the work in again.' },
  undo_collection: { label: 'Undo collection', needsReason: true, describe: 'Use only to correct a mistaken entry. The previous state is preserved in history.' },
  undo_check: { label: 'Undo check', needsReason: true, describe: 'Moves the work back to collected. The previous state is preserved in history.' },
};

export function CollectionTab({ detail }: { detail: TaskDetail }) {
  const { task } = detail;
  const toast = useToast();
  const q = useApi<{ entries: any[]; perms: { collect: boolean; correct: boolean; teacherReturn: boolean } }>(`/tasks/${task.id}/collection`);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState('');
  const [search, setSearch] = useState('');
  const [pending, setPending] = useState<Action | null>(null);
  const [historyOf, setHistoryOf] = useState<any>(null);
  const act = useAction((body: any) => api.post(`/tasks/${task.id}/collection/actions`, body), [`/tasks/${task.id}`, '/tasks']);

  const entries = useMemo(() => (q.data?.entries ?? []).filter((e) => (!filter || e.display_status === filter || e.status === filter) &&
    (!search || `${e.roll_number} ${e.student_name}`.toLowerCase().includes(search.toLowerCase()))), [q.data, filter, search]);
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState error={q.error} retry={q.refetch} />;
  const all = q.data!.entries;
  const p = q.data!.perms;
  const counts = all.reduce<Record<string, number>>((m, e) => ({ ...m, [e.status]: (m[e.status] ?? 0) + 1 }), {});
  const sel = all.filter((e) => selected.has(e.enrollment_id));
  const allowed = (a: Action) => {
    if (a === 'confirm' || a === 'verify') return p.collect;
    if (a === 'return') return p.collect || p.teacherReturn;
    return p.correct;
  };
  const eligible = (a: Action) => sel.filter((e) => ({
    confirm: ['not_collected', 'correction_required'], verify: ['collected'], return: ['collected', 'verified'],
    undo_collection: ['collected', 'verified', 'correction_required'], undo_check: ['verified', 'correction_required'],
  }[a] as string[]).includes(e.status));
  const toggle = (id: string) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const allVisibleSelected = entries.length > 0 && entries.every((e) => selected.has(e.enrollment_id));

  const run = (a: Action, reason?: string) => {
    const ids = eligible(a).map((e) => e.enrollment_id);
    act.mutate({ action: a, enrollmentIds: ids, reason: reason || undefined }, {
      onSuccess: (r: any) => {
        setPending(null);
        setSelected(new Set());
        toast.success(`${ACTIONS[a].label}: ${r.updated} updated${r.skipped.length ? `, ${r.skipped.length} skipped` : ''}`);
        if (r.skipped.length) toast.error(r.skipped.slice(0, 3).map((s: any) => s.reason).join(' · '));
      },
      onError: () => setPending(null),
    });
  };

  const record = task.type === 'record';
  return (
    <>
      <div className="figures" style={{ marginBottom: 16 }}>
        <div className="figure"><div className="label">On roster</div><div className="value">{all.length}</div></div>
        <div className="figure"><div className="label">Not collected</div><div className="value">{counts.not_collected ?? 0}</div></div>
        <div className="figure"><div className="label">Collected{record ? ', awaiting check' : ''}</div><div className="value">{counts.collected ?? 0}</div></div>
        <div className="figure"><div className="label">{record ? 'Checked (teacher queue)' : 'Checked'}</div><div className="value">{counts.verified ?? 0}</div></div>
        <div className="figure"><div className="label">Needs correction</div><div className={`value ${counts.correction_required ? 'warning-text' : ''}`}>{counts.correction_required ?? 0}</div></div>
      </div>
      {!p.collect && !p.correct && !p.teacherReturn && <div className="notice info" style={{ marginBottom: 16 }}>Read-only view. Only the class representative assigned to this subject records collection.</div>}
      {p.teacherReturn && !p.collect && <div className="notice info" style={{ marginBottom: 16 }}>Collection is confirmed by the CR. As the subject teacher you can return work for correction or correct mistaken entries with a reason.</div>}
      {act.error && <div style={{ marginBottom: 16 }}><ErrorList error={act.error} /></div>}
      <Panel title={record ? 'Record collection & verification register' : 'Assignment collection register'}>
        <div className="toolbar">
          <select className="select" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter by status">
            <option value="">All students</option>
            {['not_collected', 'overdue', 'missing', 'collected', 'verified', 'correction_required'].map((s) => <option key={s} value={s}>{STATUS[s]?.label ?? s}</option>)}
          </select>
          <input className="input grow" type="search" placeholder="Search roll number or name" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search students" />
          {sel.length > 0 && <span className="small muted">{sel.length} selected</span>}
        </div>
        {sel.length > 0 && (
          <div className="toolbar" style={{ background: 'var(--surface-2)' }}>
            {allowed('confirm') && <button className="btn sm primary" disabled={!eligible('confirm').length} onClick={() => setPending('confirm')}><ClipboardCheck /> Confirm collected ({eligible('confirm').length})</button>}
            {allowed('verify') && <button className="btn sm" disabled={!eligible('verify').length} onClick={() => setPending('verify')}><CheckCheck /> Mark checked ({eligible('verify').length})</button>}
            {allowed('return') && <button className="btn sm" disabled={!eligible('return').length} onClick={() => setPending('return')}><RotateCcw /> Return ({eligible('return').length})</button>}
            {allowed('undo_check') && <button className="btn sm ghost" disabled={!eligible('undo_check').length} onClick={() => setPending('undo_check')}><Undo2 /> Undo check</button>}
            {allowed('undo_collection') && <button className="btn sm ghost danger" disabled={!eligible('undo_collection').length} onClick={() => setPending('undo_collection')}><Undo2 /> Undo collection</button>}
            <button className="btn sm ghost" onClick={() => setSelected(new Set())}>Clear</button>
          </div>
        )}
        <div className="table-wrap" style={{ maxHeight: 640 }}><table className="table">
          <thead><tr>
            <th className="tight"><input type="checkbox" aria-label="Select all visible" checked={allVisibleSelected} onChange={() => setSelected(allVisibleSelected ? new Set() : new Set(entries.map((e) => e.enrollment_id)))} /></th>
            <th>Roll number</th><th>Student</th><th>Status</th><th>Collected</th>{record && <th>Checked</th>}<th>Note</th>{all.some((e) => e.mark_status !== undefined) && <th>Mark</th>}<th className="tight" />
          </tr></thead>
          <tbody>{entries.map((e) => (
            <tr key={e.id} className={selected.has(e.enrollment_id) ? 'selected' : ''}>
              <td className="tight"><input type="checkbox" aria-label={`Select ${e.roll_number}`} checked={selected.has(e.enrollment_id)} onChange={() => toggle(e.enrollment_id)} /></td>
              <td className="nowrap">{e.roll_number}</td>
              <td>{e.student_name}{e.enrollment_status === 'withdrawn' && <div className="sub">withdrawn</div>}</td>
              <td><Badge status={e.status === 'not_collected' ? e.display_status : e.status} /></td>
              <td className="nowrap small">{e.collected_at ? <>{fmtDateTime(e.collected_at)}<div className="sub">by {e.collected_by_name}</div>{e.is_late && <Badge tone="warning" label={`Late ${fmtDuration(e.late_seconds)}`} />}</> : '—'}</td>
              {record && <td className="nowrap small">{e.checked_at && e.status === 'verified' ? <>{fmtDateTime(e.checked_at)}<div className="sub">by {e.checked_by_name}</div></> : '—'}</td>}
              <td className="small">{e.correction_reason ?? e.check_note ?? ''}</td>
              {all.some((x) => x.mark_status !== undefined) && <td>{e.mark_status ? <Badge status={e.mark_status} /> : <span className="faint small">—</span>}</td>}
              <td className="tight"><button className="btn sm ghost" aria-label={`History for ${e.roll_number}`} onClick={() => setHistoryOf(e)}><History /></button></td>
            </tr>
          ))}</tbody>
        </table></div>
      </Panel>
      {pending && (
        <ConfirmDialog open onClose={() => setPending(null)} title={`${ACTIONS[pending].label} — ${eligible(pending).length} student(s)`} confirmLabel={ACTIONS[pending].label}
          danger={pending.startsWith('undo')} reason={ACTIONS[pending].needsReason} reasonLabel={pending === 'return' ? 'What must be corrected' : 'Reason for correction'}
          body={<>{ACTIONS[pending].describe}<div className="small" style={{ marginTop: 6 }}>{eligible(pending).slice(0, 12).map((e) => e.roll_number).join(', ')}{eligible(pending).length > 12 ? '…' : ''}</div></>}
          busy={act.isPending} onConfirm={(reason) => run(pending, reason)} />
      )}
      {historyOf && <HistoryDialog taskId={task.id} entry={historyOf} onClose={() => setHistoryOf(null)} />}
    </>
  );
}

function HistoryDialog({ taskId, entry, onClose }: { taskId: string; entry: any; onClose: () => void }) {
  const q = useApi<{ events: any[] }>(`/tasks/${taskId}/collection/${entry.enrollment_id}/history`);
  return (
    <Dialog open onClose={onClose} title={`History — ${entry.roll_number} ${entry.student_name}`}>
      {q.isLoading ? <Loading /> : q.error ? <ErrorState error={q.error} /> : q.data!.events.length === 0 ? <p className="muted">No collection activity yet.</p> : (
        <ul className="timeline">{q.data!.events.map((ev, i) => (
          <li key={i}>
            <div>{STATUS[ev.from_status]?.label ?? ev.from_status} → <strong>{STATUS[ev.to_status]?.label ?? ev.to_status}</strong></div>
            {ev.reason && <div className="small muted">{ev.reason}</div>}
            <div className="when">{ev.actor_name} ({ev.actor_role.replace('_', ' ')}) · {fmtDateTime(ev.created_at)}</div>
          </li>
        ))}</ul>
      )}
    </Dialog>
  );
}
