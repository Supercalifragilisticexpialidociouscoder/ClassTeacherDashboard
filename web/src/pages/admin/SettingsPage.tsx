import { useEffect, useState } from 'react';
import { api, useAction, useApi } from '../../api';
import { Button, ErrorList, ErrorState, Field, Loading, PageHeader, Panel, useToast } from '../../components/ui';

interface Settings { allowed_file_types: string[]; max_upload_mb: number; max_extension_days: number; max_late_penalty_percent: number; file_retention_days: number }

export function SettingsPage() {
  const toast = useToast();
  const q = useApi<{ settings: Settings; knownFileTypes: string[] }>('/admin/settings');
  const [s, setS] = useState<Settings | null>(null);
  useEffect(() => { if (q.data) setS(q.data.settings); }, [q.data]);
  const save = useAction(() => api.put('/admin/settings', s), ['/admin/settings']);
  if (q.isLoading || !s) return q.error ? <ErrorState error={q.error} /> : <Loading />;
  const dirty = JSON.stringify(s) !== JSON.stringify(q.data!.settings);

  return (
    <>
      <PageHeader title="System settings" sub="Institution-wide limits. Teachers configure each task within these limits; the server enforces them on every request." />
      <div style={{ maxWidth: 760 }}>
        <Panel>
          <form className="panel-body stack" onSubmit={(e) => { e.preventDefault(); save.mutate(undefined, { onSuccess: () => toast.success('Settings saved') }); }}>
            {save.error && <ErrorList error={save.error} />}
            <div className="field"><span className="label">Permitted upload file types</span>
              <div className="row">{q.data!.knownFileTypes.map((k) => (
                <label key={k} className="check"><input type="checkbox" checked={s.allowed_file_types.includes(k)} onChange={(e) => setS({ ...s, allowed_file_types: e.target.checked ? [...s.allowed_file_types, k] : s.allowed_file_types.filter((x) => x !== k) })} /> {k.toUpperCase()}</label>
              ))}</div>
              <div className="hint">Files are verified by their content signature. Executables, scripts and HTML are never accepted regardless of this list. Question papers are always PDF.</div>
            </div>
            <div className="form-grid">
              <Field label="Maximum upload size (MB)">{(id) => <input id={id} className="input" type="number" min={1} max={500} value={s.max_upload_mb} onChange={(e) => setS({ ...s, max_upload_mb: Number(e.target.value) })} />}</Field>
              <Field label="Maximum extension (days after original deadline)">{(id) => <input id={id} className="input" type="number" min={0} max={365} value={s.max_extension_days} onChange={(e) => setS({ ...s, max_extension_days: Number(e.target.value) })} />}</Field>
              <Field label="Maximum late penalty (%)">{(id) => <input id={id} className="input" type="number" min={0} max={100} value={s.max_late_penalty_percent} onChange={(e) => setS({ ...s, max_late_penalty_percent: Number(e.target.value) })} />}</Field>
              <Field label="File retention (days)" hint="Minimum time stored files are kept before they become eligible for purging.">{(id) => <input id={id} className="input" type="number" min={30} max={3650} value={s.file_retention_days} onChange={(e) => setS({ ...s, file_retention_days: Number(e.target.value) })} />}</Field>
            </div>
            <div className="row"><Button className="primary" type="submit" busy={save.isPending} disabled={!dirty || !s.allowed_file_types.length}>Save settings</Button>{dirty && <button type="button" className="btn ghost" onClick={() => setS(q.data!.settings)}>Discard</button>}</div>
          </form>
        </Panel>
      </div>
    </>
  );
}
