import { ChevronRight } from 'lucide-react';
import { useMemo, useState } from 'react';
import { api, useAction, useApi } from '../../api';
import { fmtShort, plural } from '../../format';
import { Button, Confirm, Dialog, Empty, ErrorState, Loading, Pill, ProgressLine, Section, Segment, type Tone, useToast } from '../../ui';

type Action = 'confirm' | 'verify' | 'return' | 'undo_collection' | 'undo_check';
type Filter = 'todo' | 'in' | 'check' | 'fix' | 'all';

const STATE: Record<string, { label: string; tone: Tone }> = {
  not_collected: { label: 'Not handed in', tone: '' },
  collected: { label: 'Handed in', tone: 'ok' },
  verified: { label: 'Checked', tone: 'ok' },
  correction_required: { label: 'Needs changes', tone: 'warn' },
};

/**
 * Physical hand-in register for assignments and records. CRs confirm and check work; teachers
 * see the same list and can send work back or correct mistakes (always with a reason).
 */
export function Register({ taskId, type }: { taskId: string; type: 'assignment' | 'record' }) {
  const toast = useToast();
  const q = useApi<any>(`/tasks/${taskId}/collection`);
  const act = useAction((b: { action: Action; enrollmentIds: string[]; reason?: string }) => api.post(`/tasks/${taskId}/collection/actions`, b), [`/tasks`]);
  const [filter, setFilter] = useState<Filter>('todo');
  const [search, setSearch] = useState('');
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<any>(null);
  const [ask, setAsk] = useState<null | { action: Action; ids: string[]; title: string; label: string; reasonDefault?: string }>(null);

  const entries: any[] = q.data?.entries ?? [];
  const record = type === 'record';
  const counts = useMemo(() => ({
    todo: entries.filter((e) => e.status === 'not_collected').length,
    in: entries.filter((e) => e.status === 'collected' || e.status === 'verified').length,
    check: entries.filter((e) => e.status === 'collected').length,
    fix: entries.filter((e) => e.status === 'correction_required').length,
    all: entries.length,
  }), [entries]);
  const shown = entries.filter((e) => {
    const f = filter === 'todo' ? e.status === 'not_collected'
      : filter === 'in' ? e.status === 'collected' || e.status === 'verified'
        : filter === 'check' ? e.status === 'collected'
          : filter === 'fix' ? e.status === 'correction_required' : true;
    return f && (!search || `${e.roll_number} ${e.student_name}`.toLowerCase().includes(search.toLowerCase()));
  });

  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState error={q.error} retry={q.refetch} />;
  const p = q.data.perms as { collect: boolean; correct: boolean; teacherReturn: boolean };

  const run = (action: Action, ids: string[], reason?: string, undoable = false) => {
    act.mutate({ action, enrollmentIds: ids, reason }, {
      onSuccess: (r: any) => {
        setAsk(null);
        setOpen(null);
        setSelected(new Set());
        const who = ids.length === 1 ? entries.find((e) => e.enrollment_id === ids[0])?.student_name : plural(r.updated, 'student');
        const msg = action === 'confirm' ? `${who} marked as handed in` : action === 'verify' ? `${who} checked` : action === 'return' ? `${who} sent back for changes` : action === 'undo_collection' ? `Undone — ${who} is back on the list` : `${who}: check undone`;
        toast.ok(r.skipped.length ? `${msg}. ${r.skipped.length} skipped: ${r.skipped[0].reason}` : msg,
          undoable ? { label: 'Undo', run: () => setAsk({ action: 'undo_collection', ids, title: 'Undo hand-in', label: 'Undo', reasonDefault: 'Marked by mistake' }) } : undefined);
      },
      onError: (e) => { setAsk(null); toast.error(e); },
    });
  };

  const filters: [Filter, string][] = [
    ['todo', `Not in (${counts.todo})`], ['in', `Handed in (${counts.in})`],
    ...(record ? [['check', `To check (${counts.check})`] as [Filter, string]] : []),
    ...(counts.fix ? [['fix', `Needs changes (${counts.fix})`] as [Filter, string]] : []), ['all', 'All'],
  ];

  return (
    <>
      <div style={{ marginBottom: 16 }}>
        <ProgressLine done={counts.in} total={entries.length} label="handed in" />
      </div>
      <Section>
        <div className="toolbar">
          <Segment<Filter> label="Show" value={filter} onChange={(f) => { setFilter(f); setSelected(new Set()); }} options={filters} />
        </div>
        <div className="toolbar">
          <input className="input" type="search" placeholder="Search name or roll number" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search students" />
          {p.collect && filter === 'todo' && shown.length > 0 && (
            <button className="btn small quiet" onClick={() => { setSelecting(!selecting); setSelected(new Set()); }}>{selecting ? 'Cancel' : 'Select'}</button>
          )}
        </div>
        {shown.length === 0 ? <Empty title={filter === 'todo' ? 'Everyone has handed in' : 'No students here'} /> : (
          <ul className="list">
            {shown.map((e) => {
              const st = STATE[e.status] ?? { label: e.status, tone: '' as Tone };
              const quick = p.collect && (e.status === 'not_collected' || e.status === 'correction_required');
              const check = p.collect && record && e.status === 'collected';
              return (
                <li key={e.id} className="item">
                  {selecting && (
                    <input type="checkbox" className="check" style={{ width: 20, height: 20 }} aria-label={`Select ${e.student_name}`} checked={selected.has(e.enrollment_id)}
                      onChange={() => setSelected((s) => { const n = new Set(s); if (n.has(e.enrollment_id)) n.delete(e.enrollment_id); else n.add(e.enrollment_id); return n; })} />
                  )}
                  <button className="item-main" style={{ background: 'none', border: 0, padding: 0, textAlign: 'left', cursor: 'pointer' }} onClick={() => setOpen(e)}>
                    <div className="item-title">{e.student_name}</div>
                    <div className="item-meta">{e.roll_number}{e.collected_at && e.status !== 'not_collected' ? ` · ${fmtShort(e.collected_at)}${e.is_late ? ' · late' : ''}` : ''}{e.status === 'correction_required' && e.correction_reason ? ` · ${e.correction_reason}` : ''}</div>
                  </button>
                  <div className="item-side">
                    {!selecting && quick ? <Button className="small primary" busy={act.isPending && act.variables?.enrollmentIds[0] === e.enrollment_id} aria-label={`Mark ${e.student_name} as handed in`} onClick={() => run('confirm', [e.enrollment_id], undefined, true)}>Handed in</Button>
                      : !selecting && check ? <Button className="small" aria-label={`Check ${e.student_name}'s record`} onClick={() => setOpen(e)}>Check</Button>
                        : <><Pill tone={st.tone}>{st.label}</Pill><button className="icon-btn" aria-label={`Options for ${e.student_name}`} onClick={() => setOpen(e)}><ChevronRight className="chevron" /></button></>}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {selecting && (
          <div className="sticky-bar">
            <div className="actions">
              <button className="btn small quiet" onClick={() => setSelected(new Set(shown.map((e) => e.enrollment_id)))}>Select all {shown.length}</button>
              <Button className="primary" disabled={!selected.size} busy={act.isPending} onClick={() => run('confirm', [...selected])}>Mark {selected.size || ''} handed in</Button>
            </div>
          </div>
        )}
      </Section>

      {open && <StudentSheet taskId={taskId} entry={open} record={record} perms={p} onClose={() => setOpen(null)}
        onAction={(action) => {
          if (action === 'verify') run('verify', [open.enrollment_id]);
          else if (action === 'confirm') run('confirm', [open.enrollment_id]);
          else setAsk({
            action, ids: [open.enrollment_id],
            title: action === 'return' ? 'Send back for changes' : action === 'undo_check' ? 'Undo check' : 'Undo hand-in',
            label: action === 'return' ? 'Send back' : 'Undo', reasonDefault: action === 'return' ? '' : 'Marked by mistake',
          });
        }} />}
      <Confirm open={!!ask} onClose={() => setAsk(null)} title={ask?.title ?? ''} confirm={ask?.label ?? ''} danger={ask?.action !== 'return'} busy={act.isPending}
        reason reasonLabel={ask?.action === 'return' ? 'What needs to change?' : 'Reason'} reasonDefault={ask?.reasonDefault}
        text={ask?.action === 'return' ? 'The student is notified and has to hand it in again.' : 'This is kept in the history.'}
        onConfirm={(reason) => ask && run(ask.action, ask.ids, reason)} />
    </>
  );
}

function StudentSheet({ taskId, entry, record, perms, onClose, onAction }: {
  taskId: string; entry: any; record: boolean; perms: { collect: boolean; correct: boolean; teacherReturn: boolean }; onClose: () => void; onAction: (a: Action) => void;
}) {
  const h = useApi<{ events: any[] }>(`/tasks/${taskId}/collection/${entry.enrollment_id}/history`);
  const st = STATE[entry.status];
  const s = entry.status;
  const canReturn = (perms.collect || perms.teacherReturn) && (s === 'collected' || s === 'verified');
  return (
    <Dialog open onClose={onClose} title={entry.student_name}>
      <p className="muted">{entry.roll_number} · <span className={`pill ${st?.tone ?? ''}`}>{st?.label}</span></p>
      {entry.collected_at && s !== 'not_collected' && <p>Handed in {fmtShort(entry.collected_at)}{entry.collected_by_name ? `, recorded by ${entry.collected_by_name}` : ''}{entry.is_late ? ' (late)' : ''}.</p>}
      {s === 'correction_required' && entry.correction_reason && <div className="note warn">Needs changes: {entry.correction_reason}</div>}
      <div className="actions" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
        {perms.collect && (s === 'not_collected' || s === 'correction_required') && <button className="btn primary" onClick={() => onAction('confirm')}>Mark handed in</button>}
        {perms.collect && record && s === 'collected' && <button className="btn primary" onClick={() => onAction('verify')}>Checked — looks good</button>}
        {canReturn && <button className="btn" onClick={() => onAction('return')}>Needs changes…</button>}
        {perms.correct && (s === 'verified' || s === 'correction_required') && <button className="btn quiet" onClick={() => onAction('undo_check')}>Undo check</button>}
        {perms.correct && s !== 'not_collected' && <button className="btn quiet danger" onClick={() => onAction('undo_collection')}>Undo hand-in</button>}
      </div>
      {(h.data?.events.length ?? 0) > 0 && (
        <div>
          <div className="small muted" style={{ marginBottom: 6 }}>History</div>
          <ul className="list small">
            {h.data!.events.map((ev, i) => (
              <li key={i} className="item" style={{ display: 'block' }}>
                {STATE[ev.from_status]?.label} → <strong>{STATE[ev.to_status]?.label}</strong> · {ev.actor_name} · {fmtShort(ev.created_at)}
                {ev.reason && <div className="muted">{ev.reason}</div>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </Dialog>
  );
}
