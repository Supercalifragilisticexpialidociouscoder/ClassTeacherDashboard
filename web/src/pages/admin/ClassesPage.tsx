import { FileUp, Plus, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, useAction, useApi } from '../../api';
import { Badge, Button, ConfirmDialog, Dialog, ErrorList, ErrorState, Field, Loading, PageHeader, Panel, useToast } from '../../components/ui';
import { fmtDate } from '../../format';

export function AdminClassesPage() {
  const q = useApi<{ classes: any[] }>('/classes?as=admin');
  const [creating, setCreating] = useState(false);
  return (
    <>
      <PageHeader title="Classes & enrolment" sub="Class sections, their subjects, class teachers and student rosters." actions={<button className="btn primary" onClick={() => setCreating(true)}><Plus /> New class</button>} />
      <Panel>
        {q.isLoading ? <Loading /> : q.error ? <ErrorState error={q.error} retry={q.refetch} /> : !q.data!.classes.length ? <div className="empty"><h3>No classes</h3><p>Create a department first, then a class section.</p></div> : (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>Class</th><th>Academic year</th><th>Year / semester</th><th className="num">Students</th><th className="num">Subjects</th><th>Status</th><th className="tight" /></tr></thead>
            <tbody>{q.data!.classes.map((c) => (
              <tr key={c.id}>
                <td><Link to={`/admin/classes/${c.id}`}>{c.department_code} {c.name}</Link></td><td>{c.academic_year}</td><td>Year {c.year_of_study} · Sem {c.semester}</td>
                <td className="num">{c.student_count}</td><td className="num">{c.subject_count}</td>
                <td>{c.is_active ? <Badge tone="success" label="Active" /> : <Badge label="Archived" />}</td>
                <td className="tight"><Link className="btn sm" to={`/admin/classes/${c.id}`}>Manage</Link></td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </Panel>
      {creating && <CreateClassDialog onClose={() => setCreating(false)} />}
    </>
  );
}

function CreateClassDialog({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const depts = useApi<{ departments: any[] }>('/admin/departments');
  const year = new Date().getFullYear();
  const [f, setF] = useState({ departmentId: '', academicYear: `${year}-${String((year + 1) % 100).padStart(2, '0')}`, name: '', yearOfStudy: '1', semester: '1' });
  const create = useAction(() => api.post('/admin/classes', { ...f, yearOfStudy: Number(f.yearOfStudy), semester: Number(f.semester) }), ['/classes']);
  return (
    <Dialog open onClose={onClose} title="New class section" footer={<><button className="btn" onClick={onClose}>Cancel</button>
      <Button className="primary" busy={create.isPending} disabled={!f.departmentId || !f.name.trim()} onClick={() => create.mutate(undefined, { onSuccess: () => { toast.success('Class created'); onClose(); } })}>Create</Button></>}>
      {create.error && <ErrorList error={create.error} />}
      <div className="form-grid">
        <Field label="Department">{(id) => <select id={id} className="select" value={f.departmentId} onChange={(e) => setF({ ...f, departmentId: e.target.value })}><option value="">Select</option>{(depts.data?.departments ?? []).map((d) => <option key={d.id} value={d.id}>{d.code} {d.name}</option>)}</select>}</Field>
        <Field label="Section name" hint="e.g. CSE-A">{(id) => <input id={id} className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} maxLength={40} />}</Field>
        <Field label="Academic year" hint="YYYY-YY">{(id) => <input id={id} className="input" value={f.academicYear} onChange={(e) => setF({ ...f, academicYear: e.target.value })} pattern="\d{4}-\d{2}" />}</Field>
        <Field label="Year of study">{(id) => <input id={id} className="input" type="number" min={1} max={6} value={f.yearOfStudy} onChange={(e) => setF({ ...f, yearOfStudy: e.target.value })} />}</Field>
        <Field label="Semester">{(id) => <input id={id} className="input" type="number" min={1} max={12} value={f.semester} onChange={(e) => setF({ ...f, semester: e.target.value })} />}</Field>
      </div>
    </Dialog>
  );
}

function csvDownload(rows: string[][], name: string) {
  const esc = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  const blob = new Blob([rows.map((r) => r.map(esc).join(',')).join('\r\n')], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function AdminClassDetailPage() {
  const { id = '' } = useParams();
  const toast = useToast();
  const m = useApi<any>(`/classes/${id}/mappings`);
  const enr = useApi<{ enrollments: any[] }>(`/admin/classes/${id}/enrollments`);
  const ct = useApi<{ assigned: any[]; candidates: any[] }>(`/admin/classes/${id}/class-teachers`);
  const inv = [`/classes`, `/admin/classes/${id}`];
  const addSubject = useAction((subjectId: string) => api.post(`/admin/classes/${id}/subjects`, { subjectId }), inv);
  const removeSubject = useAction((csId: string) => api.del(`/admin/classes/${id}/subjects/${csId}`), inv);
  const addCt = useAction((b: any) => api.post(`/admin/classes/${id}/class-teachers`, b), inv);
  const removeCt = useAction((teacherId: string) => api.del(`/admin/classes/${id}/class-teachers/${teacherId}`), inv);
  const archive = useAction((isActive: boolean) => api.patch(`/admin/classes/${id}`, { isActive }), inv);
  const [subjectToAdd, setSubjectToAdd] = useState('');
  const [ctToAdd, setCtToAdd] = useState('');
  const [ctFinalize, setCtFinalize] = useState(true);
  const [importing, setImporting] = useState(false);
  const [changing, setChanging] = useState<any>(null);
  const [search, setSearch] = useState('');

  if (m.isLoading) return <Loading />;
  if (m.error) return <ErrorState error={m.error} retry={m.refetch} />;
  const d = m.data;
  const c = d.class;
  const enrollments = (enr.data?.enrollments ?? []).filter((e) => !search || `${e.roll_number} ${e.full_name} ${e.email}`.toLowerCase().includes(search.toLowerCase()));

  return (
    <>
      <PageHeader crumbs={<Link to="/admin/classes">Classes</Link>} title={`${c.department_code} ${c.name}`} sub={`${c.academic_year} · Year ${c.year_of_study}, semester ${c.semester}`}
        actions={<><Link className="btn" to={`/classes/${id}/mappings`}>Teacher & CR mapping</Link><Link className="btn" to={`/classes/${id}`}>Class overview</Link>
          <Button className={c.is_active ? 'danger' : ''} busy={archive.isPending} onClick={() => archive.mutate(!c.is_active, { onSuccess: () => toast.success(c.is_active ? 'Class archived' : 'Class reactivated') })}>{c.is_active ? 'Archive class' : 'Reactivate'}</Button></>} />
      {!c.is_active && <div className="notice warning" style={{ marginBottom: 16 }}>This class is archived: its assignments no longer grant access.</div>}
      <div className="stack">
        <div className="grid grid-2" style={{ alignItems: 'start' }}>
          <Panel title="Subjects offered">
            {(addSubject.error || removeSubject.error) && <div className="panel-body"><ErrorList error={addSubject.error ?? removeSubject.error} /></div>}
            <div className="table-wrap"><table className="table"><tbody>
              {d.subjects.map((s: any) => (
                <tr key={s.class_subject_id}><td>{s.code}<div className="sub">{s.name}</div></td><td className="small">{s.teachers.map((t: any) => t.name).join(', ') || <span className="warning-text">No teacher</span>}</td>
                  <td className="tight">{s.task_count === 0 && <button className="btn sm ghost" aria-label={`Remove ${s.code}`} onClick={() => removeSubject.mutate(s.class_subject_id, { onSuccess: () => toast.success('Subject removed') })}><Trash2 /></button>}</td></tr>
              ))}
            </tbody></table></div>
            <div className="toolbar" style={{ borderTop: '1px solid var(--border)', borderBottom: 0 }}>
              <select className="select grow" value={subjectToAdd} onChange={(e) => setSubjectToAdd(e.target.value)} aria-label="Subject to add">
                <option value="">Add a subject…</option>{d.availableSubjects.map((s: any) => <option key={s.id} value={s.id}>{s.code} {s.name}</option>)}
              </select>
              <Button className="sm" busy={addSubject.isPending} disabled={!subjectToAdd} onClick={() => addSubject.mutate(subjectToAdd, { onSuccess: () => { setSubjectToAdd(''); toast.success('Subject added'); } })}>Add</Button>
            </div>
          </Panel>
          <Panel title="Class teachers">
            {(addCt.error || removeCt.error) && <div className="panel-body"><ErrorList error={addCt.error ?? removeCt.error} /></div>}
            {!ct.data?.assigned.length ? <div className="empty"><p>No class teacher assigned.</p></div> : (
              <div className="table-wrap"><table className="table"><tbody>
                {ct.data.assigned.map((t) => <tr key={t.id}><td>{t.name}</td><td>{t.can_finalize ? <Badge tone="success" label="May finalize marks" /> : <Badge label="Review only" />}</td>
                  <td className="tight"><button className="btn sm ghost" aria-label={`Remove ${t.name}`} onClick={() => removeCt.mutate(t.id, { onSuccess: () => toast.success('Class teacher removed') })}><Trash2 /></button></td></tr>)}
              </tbody></table></div>
            )}
            <div className="toolbar" style={{ borderTop: '1px solid var(--border)', borderBottom: 0 }}>
              <select className="select grow" value={ctToAdd} onChange={(e) => setCtToAdd(e.target.value)} aria-label="Class teacher to assign">
                <option value="">Assign or update…</option>{(ct.data?.candidates ?? []).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
              <label className="check small"><input type="checkbox" checked={ctFinalize} onChange={(e) => setCtFinalize(e.target.checked)} /> May finalize</label>
              <Button className="sm" busy={addCt.isPending} disabled={!ctToAdd} onClick={() => addCt.mutate({ teacherId: ctToAdd, canFinalize: ctFinalize }, { onSuccess: () => { setCtToAdd(''); toast.success('Class teacher saved'); } })}>Save</Button>
            </div>
          </Panel>
        </div>
        <Panel title={`Enrolment (${enr.data?.enrollments.filter((e) => e.status === 'active').length ?? 0} active)`} sub="Roll numbers are unique within this class only."
          actions={<button className="btn sm" onClick={() => setImporting(true)}><FileUp /> Import roster CSV</button>}>
          <div className="toolbar"><input className="input grow" type="search" placeholder="Search roll number, name or email" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search enrolment" /></div>
          {enr.isLoading ? <Loading /> : !enrollments.length ? <div className="empty"><p>No students enrolled. Import a roster CSV.</p></div> : (
            <div className="table-wrap" style={{ maxHeight: 560 }}><table className="table">
              <thead><tr><th>Roll</th><th>Student</th><th className="hide-sm">Register no.</th><th>Status</th><th className="hide-sm">Enrolled</th><th className="tight" /></tr></thead>
              <tbody>{enrollments.map((e) => (
                <tr key={e.id}><td className="nowrap">{e.roll_number}</td><td>{e.full_name}<div className="sub">{e.email}</div></td><td className="hide-sm small">{e.register_number ?? '—'}</td>
                  <td>{e.status === 'active' ? <Badge tone="success" label="Active" /> : <Badge label={`Withdrawn ${fmtDate(e.withdrawn_at)}`} />}</td><td className="hide-sm small">{fmtDate(e.enrolled_at)}</td>
                  <td className="tight"><button className="btn sm" onClick={() => setChanging(e)}>{e.status === 'active' ? 'Withdraw' : 'Reinstate'}</button></td></tr>
              ))}</tbody>
            </table></div>
          )}
        </Panel>
      </div>
      {importing && <ImportDialog classId={id} onClose={() => setImporting(false)} />}
      {changing && <EnrollmentDialog enrollment={changing} classId={id} onClose={() => setChanging(null)} />}
    </>
  );
}

function EnrollmentDialog({ enrollment, classId, onClose }: { enrollment: any; classId: string; onClose: () => void }) {
  const toast = useToast();
  const withdraw = enrollment.status === 'active';
  const save = useAction((reason: string) => api.patch(`/admin/enrollments/${enrollment.id}`, { status: withdraw ? 'withdrawn' : 'active', reason }), [`/admin/classes/${classId}`, '/classes']);
  return (
    <ConfirmDialog open onClose={onClose} title={`${withdraw ? 'Withdraw' : 'Reinstate'} ${enrollment.roll_number} ${enrollment.full_name}`} confirmLabel={withdraw ? 'Withdraw' : 'Reinstate'} danger={withdraw} reason busy={save.isPending}
      body={withdraw ? 'The student leaves future allocations and rosters and is removed from active PPT groups. Their submissions, collections and marks are retained.' : 'The student becomes eligible again. Teachers will see them as unallocated on published PPT tasks.'}
      onConfirm={(reason) => save.mutate(reason, { onSuccess: () => { toast.success('Enrolment updated'); onClose(); }, onError: (e) => toast.error(e) })} />
  );
}

function ImportDialog({ classId, onClose }: { classId: string; onClose: () => void }) {
  const toast = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const [csv, setCsv] = useState('roll_number,full_name,email,register_number\n');
  const imp = useAction(() => api.post(`/admin/classes/${classId}/enrollments/import`, { csv }), [`/admin/classes/${classId}`, '/classes', '/admin/users']);
  const result = imp.data as { enrolled: number; created: any[] } | undefined;
  return (
    <Dialog open wide onClose={onClose} title="Import roster" footer={result ? <button className="btn primary" onClick={onClose}>Done</button> : <><button className="btn" onClick={onClose}>Cancel</button><Button className="primary" busy={imp.isPending} onClick={() => imp.mutate(undefined, { onSuccess: (r: any) => toast.success(`${r.enrolled} enrolled`) })}>Import</Button></>}>
      {imp.error && <ErrorList error={imp.error} />}
      {result ? (
        <>
          <div className="notice success">{result.enrolled} student(s) enrolled. {result.created.length} new account(s) created.</div>
          {result.created.length > 0 && (
            <>
              <p>New accounts have temporary passwords, shown only now. Download them and distribute them securely; each student must change the password at first sign-in.</p>
              <button className="btn" onClick={() => csvDownload([['roll_number', 'full_name', 'email', 'temporary_password'], ...result.created.map((c) => [c.rollNumber, c.fullName, c.email, c.temporaryPassword])], 'classflow-new-accounts.csv')}>Download credentials CSV</button>
            </>
          )}
        </>
      ) : (
        <>
          <p className="muted">Columns: <code>roll_number, full_name, email</code> and optionally <code>register_number</code>, with a header row. Existing users are matched by email; the whole import is rejected if any row is invalid.</p>
          <input ref={fileRef} type="file" accept=".csv,text/csv" hidden onChange={async (e) => { const f = e.target.files?.[0]; if (f) setCsv(await f.text()); }} />
          <div><button className="btn sm" onClick={() => fileRef.current?.click()}><FileUp /> Load a CSV file</button></div>
          <textarea className="textarea mono" style={{ minHeight: 220 }} value={csv} onChange={(e) => setCsv(e.target.value)} aria-label="CSV content" />
        </>
      )}
    </Dialog>
  );
}
