import { Play } from 'lucide-react';
import { Link } from 'react-router-dom';
import { api, useAction, useApi } from '../../api';
import { Badge, Button, ErrorState, Loading, PageHeader, Panel, useToast } from '../../components/ui';
import { fmtBytes, fmtDateTime } from '../../format';

export function AdminOverview() {
  const toast = useToast();
  const health = useApi<{ status: string; checks: Record<string, string> }>('/health');
  const storage = useApi<any>('/admin/storage');
  const users = useApi<{ total: number }>('/admin/users?pageSize=10');
  const classes = useApi<{ classes: any[] }>('/classes?as=admin');
  const audit = useApi<{ events: any[] }>('/admin/audit?pageSize=10');
  const jobs = useAction(() => api.post('/admin/jobs/run'), ['/admin', '/tasks']);
  if (storage.isLoading || classes.isLoading) return <Loading />;
  if (storage.error) return <ErrorState error={storage.error} retry={storage.refetch} />;
  const cls = classes.data?.classes ?? [];
  const s = storage.data;

  return (
    <>
      <PageHeader title="System overview"
        actions={<Button busy={jobs.isPending} onClick={() => jobs.mutate(undefined, { onSuccess: (r: any) => toast.success(`Jobs ran: ${r.published} published, ${r.notices} notices, ${r.closed} closed`), onError: (e) => toast.error(e) })}><Play /> Run background jobs now</Button>} />
      <div className="stack">
        <div className="figures">
          <div className="figure"><div className="label">System health</div><div className="value">{health.data ? <Badge tone={health.data.status === 'ok' ? 'success' : 'danger'} label={health.data.status === 'ok' ? 'Healthy' : 'Degraded'} /> : '—'}</div>
            <div className="hint">{health.data && Object.entries(health.data.checks).map(([k, v]) => `${k}: ${v}`).join(' · ')}</div></div>
          <div className="figure"><div className="label">Users</div><div className="value">{users.data?.total ?? '—'}</div></div>
          <div className="figure"><div className="label">Active classes</div><div className="value">{cls.filter((c) => c.is_active).length}</div></div>
          <div className="figure"><div className="label">Enrolled students</div><div className="value">{cls.reduce((n, c) => n + c.student_count, 0)}</div></div>
          <div className="figure"><div className="label">Storage used</div><div className="value">{fmtBytes(Number(s.totals.bytes))}</div><div className="hint">{s.totals.files} files · {s.driver} driver</div></div>
          <div className="figure"><div className="label">Failed uploads (7 days)</div><div className={`value ${s.failuresLast7Days ? 'warning-text' : ''}`}>{s.failuresLast7Days}</div></div>
        </div>
        <div className="grid grid-2" style={{ alignItems: 'start' }}>
          <Panel title="Classes" actions={<Link className="btn sm ghost" to="/admin/classes">Manage</Link>}>
            {!cls.length ? <div className="empty"><p>No classes yet.</p></div> : (
              <div className="table-wrap"><table className="table">
                <thead><tr><th>Class</th><th className="num">Students</th><th className="num">Subjects</th><th>Status</th></tr></thead>
                <tbody>{cls.map((c) => (
                  <tr key={c.id}><td><Link to={`/admin/classes/${c.id}`}>{c.department_code} {c.name}</Link><div className="sub">{c.academic_year} · sem {c.semester}</div></td>
                    <td className="num">{c.student_count}</td><td className="num">{c.subject_count}</td><td>{c.is_active ? <Badge tone="success" label="Active" /> : <Badge label="Archived" />}</td></tr>
                ))}</tbody>
              </table></div>
            )}
          </Panel>
          <Panel title="Recent audit events" actions={<Link className="btn sm ghost" to="/admin/audit">Audit log</Link>}>
            {audit.isLoading ? <Loading /> : (
              <div className="table-wrap"><table className="table"><tbody>
                {(audit.data?.events ?? []).map((e) => (
                  <tr key={e.id}><td className="nowrap small">{fmtDateTime(e.occurred_at)}</td><td><code>{e.action}</code><div className="sub">{e.actor_name ?? 'System'} · {e.summary}</div></td></tr>
                ))}
              </tbody></table></div>
            )}
          </Panel>
        </div>
        <p className="small faint">Background jobs (scheduled publication, deadline reminders, cutoff processing) also run automatically every few minutes on the server.</p>
      </div>
    </>
  );
}
