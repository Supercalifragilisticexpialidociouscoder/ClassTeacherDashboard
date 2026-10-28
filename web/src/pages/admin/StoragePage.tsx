import { useApi } from '../../api';
import { Badge, ErrorState, Loading, PageHeader, Panel } from '../../components/ui';
import { fmtBytes, fmtDateTime } from '../../format';

export function StoragePage() {
  const q = useApi<any>('/admin/storage');
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState error={q.error} retry={q.refetch} />;
  const s = q.data;
  return (
    <>
      <PageHeader title="Storage" sub="File contents live in private storage; only metadata is in the database. Superseded versions are kept for audit until their retention date." />
      <div className="stack">
        <div className="figures">
          <div className="figure"><div className="label">Driver</div><div className="value" style={{ fontSize: 16 }}>{s.driver === 's3' ? 'S3-compatible bucket' : 'Local private directory'}</div></div>
          <div className="figure"><div className="label">Health</div><div className="value">{s.health === 'ok' ? <Badge tone="success" label="Reachable" /> : <Badge tone="danger" label="Unavailable" />}</div></div>
          <div className="figure"><div className="label">Stored</div><div className="value">{fmtBytes(Number(s.totals.bytes))}</div><div className="hint">{s.totals.files} files</div></div>
          <div className="figure"><div className="label">Superseded versions</div><div className="value">{fmtBytes(Number(s.totals.superseded_bytes))}</div><div className="hint">{s.totals.superseded} files retained</div></div>
          <div className="figure"><div className="label">Failed uploads (7 days)</div><div className={`value ${s.failuresLast7Days ? 'warning-text' : ''}`}>{s.failuresLast7Days}</div></div>
        </div>
        <Panel title="Usage by purpose">
          <div className="table-wrap"><table className="table">
            <thead><tr><th>Purpose</th><th className="num">Files</th><th className="num">Size</th></tr></thead>
            <tbody>{s.byPurpose.map((p: any) => <tr key={p.purpose}><td>{p.purpose.replace('_', ' ')}</td><td className="num">{p.files}</td><td className="num">{fmtBytes(Number(p.bytes))}</td></tr>)}</tbody>
          </table></div>
        </Panel>
        <Panel title="Recent failed uploads" sub="Rejected or failed uploads never create a submission. Rejections for wrong type or size are expected; storage errors are not.">
          {!s.recentFailures.length ? <div className="empty"><p>No failed uploads.</p></div> : (
            <div className="table-wrap"><table className="table">
              <thead><tr><th>When</th><th>User</th><th>Task</th><th>File</th><th>Reason</th></tr></thead>
              <tbody>{s.recentFailures.map((f: any) => (
                <tr key={f.id}>
                  <td className="nowrap small">{fmtDateTime(f.created_at)}</td><td>{f.user_name ?? '—'}</td><td className="small">{f.task_title ?? '—'}</td>
                  <td className="small" style={{ overflowWrap: 'anywhere' }}>{f.original_name || '—'}{f.size_bytes ? <div className="sub">{fmtBytes(f.size_bytes)}</div> : null}</td>
                  <td className="small">{f.reason.startsWith('storage_unavailable') ? <span className="danger-text">{f.reason}</span> : f.reason}</td>
                </tr>
              ))}</tbody>
            </table></div>
          )}
        </Panel>
      </div>
    </>
  );
}
