import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, qs, useAction, useApi } from '../../api';
import { fmtBytes, fmtShort } from '../../format';
import { Button, Dialog, Empty, ErrorState, Errors, Field, Loading, PageHead, Pill, Section, useToast } from '../../ui';
import { Classes } from './Classes';
import { People } from './People';

const TABS = [['people', 'People'], ['classes', 'Classes'], ['subjects', 'Subjects'], ['settings', 'Settings'], ['activity', 'Activity log']] as const;

export function Admin() {
  const { tab = 'people' } = useParams();
  return (
    <main className="page wide">
      <PageHead title="Admin" />
      <nav className="steps" aria-label="Admin sections">
        {TABS.map(([k, l]) => <Link key={k} to={`/admin/${k}`} className={tab === k ? 'active' : ''}>{l}</Link>)}
      </nav>
      {tab === 'people' && <People />}
      {tab === 'classes' && <Classes />}
      {tab === 'subjects' && <Subjects />}
      {tab === 'settings' && <System />}
      {tab === 'activity' && <Activity />}
    </main>
  );
}

function Subjects() {
  const toast = useToast();
  const depts = useApi<{ departments: any[] }>('/admin/departments');
  const subjects = useApi<{ subjects: any[] }>('/admin/subjects');
  const [adding, setAdding] = useState<'subject' | 'department' | null>(null);
  const [f, setF] = useState({ departmentId: '', code: '', name: '' });
  const add = useAction(() => (adding === 'department' ? api.post('/admin/departments', { code: f.code, name: f.name }) : api.post('/admin/subjects', f)), ['/admin']);
  useEffect(() => setF((x) => ({ ...x, departmentId: x.departmentId || depts.data?.departments[0]?.id || '' })), [depts.data]);
  if (subjects.isLoading || depts.isLoading) return <Loading />;
  return (
    <>
      <Section title="Subjects" count={subjects.data?.subjects.length} action={<button className="btn small" onClick={() => setAdding('subject')}>Add subject</button>}>
        <ul className="list">
          {(subjects.data?.subjects ?? []).map((s) => <li key={s.id} className="item"><div className="item-main"><div className="item-title">{s.code} {s.name}</div><div className="item-meta">{s.department_code}</div></div></li>)}
        </ul>
      </Section>
      <Section title="Departments" action={<button className="btn small" onClick={() => setAdding('department')}>Add department</button>}>
        <ul className="list">
          {(depts.data?.departments ?? []).map((d) => <li key={d.id} className="item"><div className="item-main"><div className="item-title">{d.code}</div><div className="item-meta">{d.name}</div></div></li>)}
        </ul>
      </Section>
      <Dialog open={!!adding} onClose={() => setAdding(null)} title={adding === 'department' ? 'Add department' : 'Add subject'} footer={<>
        <button className="btn" onClick={() => setAdding(null)}>Cancel</button>
        <Button className="primary" busy={add.isPending} disabled={f.code.length < 2 || f.name.trim().length < 2} onClick={() => add.mutate(undefined, { onSuccess: () => { toast.ok('Added'); setAdding(null); setF({ ...f, code: '', name: '' }); } })}>Add</Button>
      </>}>
        <Errors error={add.error} />
        {adding === 'subject' && <Field label="Department">{(id) => <select id={id} className="select" value={f.departmentId} onChange={(e) => setF({ ...f, departmentId: e.target.value })}>{(depts.data?.departments ?? []).map((d) => <option key={d.id} value={d.id}>{d.code} {d.name}</option>)}</select>}</Field>}
        <Field label="Code" hint={adding === 'subject' ? 'e.g. CS502' : 'e.g. CSE'}>{(id) => <input id={id} className="input" value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase() })} />}</Field>
        <Field label="Name">{(id) => <input id={id} className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />}</Field>
      </Dialog>
    </>
  );
}

function System() {
  const toast = useToast();
  const q = useApi<{ settings: any; knownFileTypes: string[] }>('/admin/settings');
  const storage = useApi<any>('/admin/storage');
  const health = useApi<{ status: string; checks: Record<string, string> }>('/health');
  const [s, setS] = useState<any>(null);
  useEffect(() => { if (q.data) setS(q.data.settings); }, [q.data]);
  const save = useAction(() => api.put('/admin/settings', s), ['/admin/settings']);
  const jobs = useAction(() => api.post('/admin/jobs/run'), ['/admin', '/tasks']);
  if (q.isLoading || !s) return q.error ? <ErrorState error={q.error} /> : <Loading />;
  const dirty = JSON.stringify(s) !== JSON.stringify(q.data!.settings);
  const st = storage.data;

  return (
    <>
      <Section title="Rules for every task" body>
        <Errors error={save.error} />
        <div className="field"><span className="label">Files students may upload</span>
          <div className="chips">{q.data!.knownFileTypes.map((k) => (
            <label key={k} className="chip check"><input type="checkbox" checked={s.allowed_file_types.includes(k)} onChange={(e) => setS({ ...s, allowed_file_types: e.target.checked ? [...s.allowed_file_types, k] : s.allowed_file_types.filter((x: string) => x !== k) })} />{k.toUpperCase()}</label>
          ))}</div>
        </div>
        <div className="grid-2">
          <Field label="Largest upload (MB)">{(id) => <input id={id} className="input" type="number" min={1} max={500} value={s.max_upload_mb} onChange={(e) => setS({ ...s, max_upload_mb: Number(e.target.value) })} />}</Field>
          <Field label="Longest extension (days)">{(id) => <input id={id} className="input" type="number" min={0} max={365} value={s.max_extension_days} onChange={(e) => setS({ ...s, max_extension_days: Number(e.target.value) })} />}</Field>
          <Field label="Biggest late deduction (%)">{(id) => <input id={id} className="input" type="number" min={0} max={100} value={s.max_late_penalty_percent} onChange={(e) => setS({ ...s, max_late_penalty_percent: Number(e.target.value) })} />}</Field>
          <Field label="Keep old file versions for (days)">{(id) => <input id={id} className="input" type="number" min={30} max={3650} value={s.file_retention_days} onChange={(e) => setS({ ...s, file_retention_days: Number(e.target.value) })} />}</Field>
        </div>
        <div className="actions"><Button className="primary" busy={save.isPending} disabled={!dirty || !s.allowed_file_types.length} onClick={() => save.mutate(undefined, { onSuccess: () => toast.ok('Saved') })}>Save</Button></div>
      </Section>
      <Section title="System" body>
        <dl className="kv">
          <dt>Status</dt><dd>{health.data ? <Pill tone={health.data.status === 'ok' ? 'ok' : 'bad'}>{health.data.status === 'ok' ? 'Working' : 'Problem'}</Pill> : '…'}{health.data && <span className="muted small"> database {health.data.checks.database}, storage {health.data.checks.storage}</span>}</dd>
          {st && <><dt>Files stored</dt><dd>{fmtBytes(Number(st.totals.bytes))} in {st.totals.files} files ({st.driver === 's3' ? 'cloud bucket' : 'server disk'})</dd></>}
          {st && <><dt>Failed uploads (7 days)</dt><dd>{st.failuresLast7Days}</dd></>}
        </dl>
        <div className="actions"><Button busy={jobs.isPending} onClick={() => jobs.mutate(undefined, { onSuccess: (r: any) => toast.ok(`Done: ${r.notices} reminders sent, ${r.closed} tasks closed`), onError: toast.error })}>Run reminders and deadline checks now</Button></div>
        <p className="small muted">These also run automatically every few minutes.</p>
        {st?.recentFailures?.length > 0 && (
          <details className="more"><summary>Recent failed uploads</summary>
            <ul className="list">{st.recentFailures.slice(0, 20).map((f: any) => <li key={f.id} className="item"><div className="item-main"><div className="item-title">{f.original_name || 'Unknown file'}</div><div className="item-meta">{f.user_name} · {fmtShort(f.created_at)} · {f.reason}</div></div></li>)}</ul>
          </details>
        )}
      </Section>
    </>
  );
}

function Activity() {
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  const q = useApi<{ events: any[]; total: number; pageSize: number }>(`/admin/audit${qs({ q: search || undefined, page, pageSize: 50 })}`);
  const pages = q.data ? Math.max(1, Math.ceil(q.data.total / q.data.pageSize)) : 1;
  return (
    <Section>
      <div className="toolbar"><input className="input" type="search" placeholder="Search what happened or who" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} aria-label="Search activity" /></div>
      {q.isLoading ? <Loading /> : q.error ? <ErrorState error={q.error} /> : !q.data!.events.length ? <Empty title="Nothing found" /> : (
        <ul className="list">
          {q.data!.events.map((e) => (
            <li key={e.id}>
              <button className="item" onClick={() => setOpen(open === e.id ? null : e.id)}>
                <div className="item-main">
                  <div className="item-title" style={{ fontWeight: 400 }}>{e.summary}</div>
                  <div className="item-meta">{e.actor_name ?? 'System'} · {fmtShort(e.occurred_at)}{e.reason ? ` · “${e.reason}”` : ''}</div>
                </div>
              </button>
              {open === e.id && (e.before || e.after) && (
                <div className="grid-2 small" style={{ padding: '10px 4px 4px' }}>
                  <div><div className="muted">Before</div><pre className="mono" style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{e.before ? JSON.stringify(e.before, null, 2) : '—'}</pre></div>
                  <div><div className="muted">After</div><pre className="mono" style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{e.after ? JSON.stringify(e.after, null, 2) : '—'}</pre></div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className="section-body actions" style={{ marginTop: 14, justifyContent: 'space-between' }}>
        <button className="btn small" disabled={page <= 1} onClick={() => setPage(page - 1)}>Newer</button>
        <span className="small muted">Page {page} of {pages}</span>
        <button className="btn small" disabled={page >= pages} onClick={() => setPage(page + 1)}>Older</button>
      </div>
    </Section>
  );
}
