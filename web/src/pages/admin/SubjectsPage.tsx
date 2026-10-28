import { useState } from 'react';
import { api, useAction, useApi } from '../../api';
import { Button, ErrorList, ErrorState, Field, Loading, PageHeader, Panel, useToast } from '../../components/ui';

export function SubjectsPage() {
  const toast = useToast();
  const depts = useApi<{ departments: any[] }>('/admin/departments');
  const subjects = useApi<{ subjects: any[] }>('/admin/subjects');
  const [dept, setDept] = useState({ code: '', name: '' });
  const [subj, setSubj] = useState({ departmentId: '', code: '', name: '' });
  const [filter, setFilter] = useState('');
  const addDept = useAction(() => api.post('/admin/departments', dept), ['/admin/departments']);
  const addSubj = useAction(() => api.post('/admin/subjects', subj), ['/admin/subjects']);
  const list = (subjects.data?.subjects ?? []).filter((s) => !filter || s.department_id === filter);

  return (
    <>
      <PageHeader title="Departments & subjects" sub="Subjects belong to a department and are offered to classes from each class's page." />
      <div className="grid split">
        <Panel title={`Subjects (${subjects.data?.subjects.length ?? 0})`} actions={
          <select className="select sm" style={{ width: 'auto' }} value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Department filter">
            <option value="">All departments</option>{(depts.data?.departments ?? []).map((d) => <option key={d.id} value={d.id}>{d.code}</option>)}
          </select>}>
          {subjects.isLoading ? <Loading /> : subjects.error ? <ErrorState error={subjects.error} /> : !list.length ? <div className="empty"><p>No subjects yet.</p></div> : (
            <div className="table-wrap"><table className="table">
              <thead><tr><th>Code</th><th>Name</th><th>Department</th></tr></thead>
              <tbody>{list.map((s) => <tr key={s.id}><td className="nowrap">{s.code}</td><td>{s.name}</td><td>{s.department_code}</td></tr>)}</tbody>
            </table></div>
          )}
          <form className="panel-body stack" style={{ borderTop: '1px solid var(--border)', gap: 10 }} onSubmit={(e) => { e.preventDefault(); addSubj.mutate(undefined, { onSuccess: () => { setSubj({ ...subj, code: '', name: '' }); toast.success('Subject created'); } }); }}>
            <h3>New subject</h3>
            {addSubj.error && <ErrorList error={addSubj.error} />}
            <div className="form-grid">
              <Field label="Department">{(id) => <select id={id} className="select" value={subj.departmentId} onChange={(e) => setSubj({ ...subj, departmentId: e.target.value })}><option value="">Select</option>{(depts.data?.departments ?? []).map((d) => <option key={d.id} value={d.id}>{d.code} {d.name}</option>)}</select>}</Field>
              <Field label="Code" hint="2–16 capitals, digits or hyphens, e.g. CS502">{(id) => <input id={id} className="input" value={subj.code} onChange={(e) => setSubj({ ...subj, code: e.target.value.toUpperCase() })} />}</Field>
              <Field label="Name" className="span-2">{(id) => <input id={id} className="input" value={subj.name} onChange={(e) => setSubj({ ...subj, name: e.target.value })} />}</Field>
            </div>
            <div><Button className="primary" type="submit" busy={addSubj.isPending} disabled={!subj.departmentId || subj.code.length < 2 || subj.name.trim().length < 2}>Create subject</Button></div>
          </form>
        </Panel>
        <Panel title="Departments">
          {depts.isLoading ? <Loading /> : (
            <div className="table-wrap"><table className="table"><tbody>
              {(depts.data?.departments ?? []).map((d) => <tr key={d.id}><td className="nowrap"><strong>{d.code}</strong></td><td>{d.name}</td></tr>)}
            </tbody></table></div>
          )}
          <form className="panel-body stack" style={{ borderTop: '1px solid var(--border)', gap: 10 }} onSubmit={(e) => { e.preventDefault(); addDept.mutate(undefined, { onSuccess: () => { setDept({ code: '', name: '' }); toast.success('Department created'); } }); }}>
            <h3>New department</h3>
            {addDept.error && <ErrorList error={addDept.error} />}
            <Field label="Code">{(id) => <input id={id} className="input" value={dept.code} onChange={(e) => setDept({ ...dept, code: e.target.value.toUpperCase() })} />}</Field>
            <Field label="Name">{(id) => <input id={id} className="input" value={dept.name} onChange={(e) => setDept({ ...dept, name: e.target.value })} />}</Field>
            <div><Button className="primary" type="submit" busy={addDept.isPending} disabled={dept.code.length < 2 || dept.name.trim().length < 2}>Create department</Button></div>
          </form>
        </Panel>
      </div>
    </>
  );
}
