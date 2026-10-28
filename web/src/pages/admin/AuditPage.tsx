import { Fragment, useState } from 'react';
import { Link } from 'react-router-dom';
import { qs, useApi } from '../../api';
import { ErrorState, Loading, PageHeader, Pager, Panel } from '../../components/ui';
import { fmtDateTime, fromInputValue } from '../../format';

const ENTITY_TYPES = ['task', 'submission', 'collection_entry', 'mark', 'file', 'user', 'session', 'class', 'class_subject', 'cr_assignment', 'enrollment', 'ppt_group', 'report', 'system_settings'];

export function AuditPage() {
  const [f, setF] = useState({ q: '', action: '', entityType: '', from: '', to: '' });
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  const set = (patch: Partial<typeof f>) => { setF({ ...f, ...patch }); setPage(1); };
  const q = useApi<{ events: any[]; total: number; page: number; pageSize: number }>(`/admin/audit${qs({
    q: f.q || undefined, action: f.action || undefined, entityType: f.entityType || undefined,
    from: f.from ? fromInputValue(f.from) : undefined, to: f.to ? fromInputValue(f.to) : undefined, page, pageSize: 50,
  })}`);

  return (
    <>
      <PageHeader title="Audit log" sub="Append-only: the database rejects any update or deletion of audit events. Passwords and tokens are never recorded." />
      <Panel>
        <div className="toolbar">
          <input className="input grow" type="search" placeholder="Search summary or actor" value={f.q} onChange={(e) => set({ q: e.target.value })} aria-label="Search" />
          <input className="input" placeholder="Action prefix, e.g. marks." value={f.action} onChange={(e) => set({ action: e.target.value })} aria-label="Action prefix" />
          <select className="select" value={f.entityType} onChange={(e) => set({ entityType: e.target.value })} aria-label="Entity type">
            <option value="">Any entity</option>{ENTITY_TYPES.map((t) => <option key={t} value={t}>{t.replace('_', ' ')}</option>)}
          </select>
          <input className="input" type="datetime-local" value={f.from} onChange={(e) => set({ from: e.target.value })} aria-label="From" />
          <input className="input" type="datetime-local" value={f.to} onChange={(e) => set({ to: e.target.value })} aria-label="To" />
        </div>
        {q.isLoading ? <Loading /> : q.error ? <ErrorState error={q.error} retry={q.refetch} /> : !q.data!.events.length ? <div className="empty"><p>No events match.</p></div> : (
          <>
            <div className="table-wrap"><table className="table">
              <thead><tr><th>When</th><th>Actor</th><th>Action</th><th>Summary</th><th className="tight" /></tr></thead>
              <tbody>{q.data!.events.map((e) => (
                <Fragment key={e.id}>
                  <tr>
                    <td className="nowrap small">{fmtDateTime(e.occurred_at)}</td>
                    <td className="nowrap">{e.actor_name ?? 'System'}<div className="sub">{e.actor_role.replace('_', ' ')}{e.ip ? ` · ${e.ip}` : ''}</div></td>
                    <td><code>{e.action}</code><div className="sub">{e.entity_type}</div></td>
                    <td>{e.summary}{e.task_id && <> · <Link to={`/tasks/${e.task_id}`}>task</Link></>}{e.reason && <div className="sub">Reason: {e.reason}</div>}</td>
                    <td className="tight">{(e.before || e.after) && <button className="btn sm ghost" aria-expanded={open === e.id} onClick={() => setOpen(open === e.id ? null : e.id)}>{open === e.id ? 'Hide' : 'Details'}</button>}</td>
                  </tr>
                  {open === e.id && (
                    <tr><td colSpan={5} style={{ background: 'var(--surface-2)' }}>
                      <div className="grid grid-2">
                        <div><div className="small muted">Before</div><pre className="mono" style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{e.before ? JSON.stringify(e.before, null, 2) : '—'}</pre></div>
                        <div><div className="small muted">After</div><pre className="mono" style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{e.after ? JSON.stringify(e.after, null, 2) : '—'}</pre></div>
                      </div>
                      <div className="small faint" style={{ marginTop: 6 }}>Event {e.id}{e.request_id ? ` · request ${e.request_id}` : ''}{e.entity_id ? ` · entity ${e.entity_id}` : ''}</div>
                    </td></tr>
                  )}
                </Fragment>
              ))}</tbody>
            </table></div>
            <Pager page={q.data!.page} pageSize={q.data!.pageSize} total={q.data!.total} onPage={setPage} />
          </>
        )}
      </Panel>
    </>
  );
}
