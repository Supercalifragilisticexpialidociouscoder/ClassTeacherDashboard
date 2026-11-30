import { ChevronRight, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, useAction, useApi } from '../../api';
import { className, fmtShort, plural } from '../../format';
import { Button, Confirm, Dialog, Empty, ErrorState, Errors, Field, Loading, Pill, Section, useToast } from '../../ui';

export function Classes() {
  const [params, setParams] = useSearchParams();
  const selected = params.get('class');
  const q = useApi<{ classes: any[] }>('/classes?as=admin');
  const [adding, setAdding] = useState(false);
  if (selected) return <ClassAdmin id={selected} onBack={() => setParams({})} />;
  return (
    <>
      <Section title="Classes" count={q.data?.classes.length} action={<button className="btn small primary" onClick={() => setAdding(true)}>Add class</button>}>
        {q.isLoading ? <Loading /> : q.error ? <ErrorState error={q.error} /> : !q.data!.classes.length ? <Empty title="No classes yet" /> : (
          <ul className="list">
            {q.data!.classes.map((c) => (
              <li key={c.id}>
                <button className="item" onClick={() => setParams({ class: c.id })}>
                  <div className="item-main">
                    <div className="item-title">{className(c.department_code, c.name)}</div>
                    <div className="item-meta">{c.academic_year} · Year {c.year_of_study}, sem {c.semester} · {plural(c.student_count, 'student')} · {plural(c.subject_count, 'subject')}</div>
                  </div>
                  <div className="item-side">{!c.is_active && <Pill>Archived</Pill>}<ChevronRight className="chevron" /></div>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Section>
      {adding && <AddClass onClose={() => setAdding(false)} />}
    </>
  );
}

function AddClass({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const depts = useApi<{ departments: any[] }>('/admin/departments');
  const y = new Date().getFullYear();
  const [f, setF] = useState({ departmentId: '', name: '', academicYear: `${y}-${String((y + 1) % 100).padStart(2, '0')}`, yearOfStudy: '1', semester: '1' });
  const add = useAction(() => api.post('/admin/classes', { ...f, departmentId: f.departmentId || depts.data?.departments[0]?.id, yearOfStudy: Number(f.yearOfStudy), semester: Number(f.semester) }), ['/classes']);
  return (
    <Dialog open onClose={onClose} title="Add class" footer={<><button className="btn" onClick={onClose}>Cancel</button>
      <Button className="primary" busy={add.isPending} disabled={!f.name.trim()} onClick={() => add.mutate(undefined, { onSuccess: () => { toast.ok('Class added'); onClose(); } })}>Add</Button></>}>
      <Errors error={add.error} />
      <Field label="Department">{(id) => <select id={id} className="select" value={f.departmentId} onChange={(e) => setF({ ...f, departmentId: e.target.value })}>{(depts.data?.departments ?? []).map((d) => <option key={d.id} value={d.id}>{d.code} {d.name}</option>)}</select>}</Field>
      <Field label="Section name" hint="e.g. CSE-A">{(id) => <input id={id} className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />}</Field>
      <div className="grid-3">
        <Field label="Academic year">{(id) => <input id={id} className="input" value={f.academicYear} onChange={(e) => setF({ ...f, academicYear: e.target.value })} />}</Field>
        <Field label="Year">{(id) => <input id={id} className="input" type="number" min={1} max={6} value={f.yearOfStudy} onChange={(e) => setF({ ...f, yearOfStudy: e.target.value })} />}</Field>
        <Field label="Semester">{(id) => <input id={id} className="input" type="number" min={1} max={12} value={f.semester} onChange={(e) => setF({ ...f, semester: e.target.value })} />}</Field>
      </div>
    </Dialog>
  );
}

function ClassAdmin({ id, onBack }: { id: string; onBack: () => void }) {
  const toast = useToast();
  const m = useApi<any>(`/classes/${id}/mappings`);
  const ct = useApi<{ assigned: any[]; candidates: any[] }>(`/admin/classes/${id}/class-teachers`);
  const enr = useApi<{ enrollments: any[] }>(`/admin/classes/${id}/enrollments`);
  const inv = ['/classes', '/admin/classes'];
  const addSubject = useAction((subjectId: string) => api.post(`/admin/classes/${id}/subjects`, { subjectId }), inv);
  const removeSubject = useAction((csId: string) => api.del(`/admin/classes/${id}/subjects/${csId}`), inv);
  const setCt = useAction((b: any) => api.post(`/admin/classes/${id}/class-teachers`, b), inv);
  const removeCt = useAction((tid: string) => api.del(`/admin/classes/${id}/class-teachers/${tid}`), inv);
  const archive = useAction((isActive: boolean) => api.patch(`/admin/classes/${id}`, { isActive }), inv);
  const [subjectToAdd, setSubjectToAdd] = useState('');
  const [teacherToAdd, setTeacherToAdd] = useState('');
  const [importing, setImporting] = useState(false);
  const [changing, setChanging] = useState<any>(null);
  const [search, setSearch] = useState('');
  if (m.isLoading) return <Loading />;
  if (m.error) return <ErrorState error={m.error} />;
  const c = m.data.class;
  const students = (enr.data?.enrollments ?? []).filter((e) => !search || `${e.roll_number} ${e.full_name} ${e.email}`.toLowerCase().includes(search.toLowerCase()));

  return (
    <div className="stack">
      <div className="actions" style={{ justifyContent: 'space-between' }}>
        <button className="btn small quiet" onClick={onBack}>← All classes</button>
        <div className="actions">
          <Link className="btn small" to={`/class/${id}`}>Progress</Link>
          <Link className="btn small" to={`/class/${id}/settings`}>Teachers & CRs</Link>
          <Button className="small quiet danger" busy={archive.isPending} onClick={() => archive.mutate(!c.is_active, { onSuccess: () => toast.ok(c.is_active ? 'Archived' : 'Restored') })}>{c.is_active ? 'Archive' : 'Restore'}</Button>
        </div>
      </div>
      <h2 style={{ fontSize: 20 }}>{className(c.department_code, c.name)} <span className="muted" style={{ fontWeight: 400 }}>· {c.academic_year}</span></h2>
      <Errors error={addSubject.error ?? removeSubject.error ?? setCt.error} />

      <Section title="Subjects">
        <ul className="list">
          {m.data.subjects.map((s: any) => (
            <li key={s.class_subject_id} className="item">
              <div className="item-main"><div className="item-title">{s.code} {s.name}</div><div className="item-meta">{s.teachers.map((t: any) => t.name).join(', ') || 'No teacher'} · {plural(s.task_count, 'task')}</div></div>
              {s.task_count === 0 && <button className="icon-btn" aria-label={`Remove ${s.code}`} onClick={() => removeSubject.mutate(s.class_subject_id, { onSuccess: () => toast.ok('Removed') })}><X /></button>}
            </li>
          ))}
        </ul>
        {m.data.availableSubjects.length > 0 && (
          <div className="toolbar" style={{ paddingTop: 14, paddingBottom: 0 }}>
            <select className="select" style={{ flex: 1 }} value={subjectToAdd} onChange={(e) => setSubjectToAdd(e.target.value)} aria-label="Subject to add">
              <option value="">Add a subject…</option>{m.data.availableSubjects.map((s: any) => <option key={s.id} value={s.id}>{s.code} {s.name}</option>)}
            </select>
            <Button className="small" disabled={!subjectToAdd} busy={addSubject.isPending} onClick={() => addSubject.mutate(subjectToAdd, { onSuccess: () => { setSubjectToAdd(''); toast.ok('Added'); } })}>Add</Button>
          </div>
        )}
      </Section>

      <Section title="Class teacher">
        <ul className="list">
          {(ct.data?.assigned ?? []).map((t) => (
            <li key={t.id} className="item">
              <div className="item-main"><div className="item-title">{t.name}</div><div className="item-meta">{t.can_finalize ? 'Can finalise marks' : 'Reviews marks only'}</div></div>
              <button className="icon-btn" aria-label={`Remove ${t.name}`} onClick={() => removeCt.mutate(t.id, { onSuccess: () => toast.ok('Removed') })}><X /></button>
            </li>
          ))}
        </ul>
        <div className="toolbar" style={{ paddingTop: (ct.data?.assigned.length ?? 0) ? 14 : 0, paddingBottom: 0 }}>
          <select className="select" style={{ flex: 1 }} value={teacherToAdd} onChange={(e) => setTeacherToAdd(e.target.value)} aria-label="Class teacher">
            <option value="">Set class teacher…</option>{(ct.data?.candidates ?? []).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
          <Button className="small" disabled={!teacherToAdd} busy={setCt.isPending} onClick={() => setCt.mutate({ teacherId: teacherToAdd, canFinalize: true }, { onSuccess: () => { setTeacherToAdd(''); toast.ok('Saved'); } })}>Save</Button>
        </div>
      </Section>

      <Section title="Students" count={enr.data?.enrollments.filter((e) => e.status === 'active').length} action={<button className="btn small" onClick={() => setImporting(true)}>Import list</button>}>
        <div className="toolbar"><input className="input" type="search" placeholder="Search" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search students" /></div>
        {enr.isLoading ? <Loading /> : !students.length ? <Empty title="No students" /> : (
          <ul className="list">
            {students.slice(0, 200).map((e) => (
              <li key={e.id}>
                <button className="item" onClick={() => setChanging(e)}>
                  <div className="item-main"><div className="item-title">{e.full_name}</div><div className="item-meta">{e.roll_number} · {e.email}</div></div>
                  {e.status !== 'active' && <Pill>Left {fmtShort(e.withdrawn_at)}</Pill>}
                </button>
              </li>
            ))}
          </ul>
        )}
      </Section>
      {importing && <ImportStudents classId={id} onClose={() => setImporting(false)} />}
      {changing && <ChangeEnrollment e={changing} classId={id} onClose={() => setChanging(null)} />}
    </div>
  );
}

function ChangeEnrollment({ e, classId, onClose }: { e: any; classId: string; onClose: () => void }) {
  const toast = useToast();
  const leaving = e.status === 'active';
  const save = useAction((reason: string) => api.patch(`/admin/enrollments/${e.id}`, { status: leaving ? 'withdrawn' : 'active', reason }), [`/admin/classes/${classId}`, '/classes']);
  return (
    <Confirm open onClose={onClose} title={leaving ? `Remove ${e.full_name} from this class?` : `Bring ${e.full_name} back?`} confirm={leaving ? 'Remove' : 'Bring back'} danger={leaving} reason busy={save.isPending}
      text={leaving ? 'They stop getting new work and leave any presentation groups. Their past work and marks are kept.' : 'They’ll show up again in the class lists.'}
      onConfirm={(reason) => save.mutate(reason, { onSuccess: () => { toast.ok('Updated'); onClose(); }, onError: toast.error })} />
  );
}

function ImportStudents({ classId, onClose }: { classId: string; onClose: () => void }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [csv, setCsv] = useState('roll_number,full_name,email,register_number\n');
  const imp = useAction(() => api.post(`/admin/classes/${classId}/enrollments/import`, { csv }), [`/admin/classes/${classId}`, '/classes', '/admin/users']);
  const result = imp.data as { enrolled: number; created: any[] } | undefined;
  const download = () => {
    const rows = [['roll_number', 'full_name', 'email', 'temporary_password'], ...result!.created.map((c) => [c.rollNumber, c.fullName, c.email, c.temporaryPassword])];
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([rows.map((r) => r.join(',')).join('\r\n')], { type: 'text/csv' }));
    a.download = 'new-student-passwords.csv';
    a.click();
  };
  return (
    <Dialog open onClose={onClose} title="Import students" footer={result ? <button className="btn primary" onClick={onClose}>Done</button> : <>
      <button className="btn" onClick={onClose}>Cancel</button><Button className="primary" busy={imp.isPending} onClick={() => imp.mutate()}>Import</Button></>}>
      <Errors error={imp.error} />
      {result ? (
        <>
          <div className="note ok">{plural(result.enrolled, 'student')} added. {plural(result.created.length, 'new account')} created.</div>
          {result.created.length > 0 && <><p>New accounts need their temporary passwords. They’re shown only now.</p><button className="btn" onClick={download}>Download passwords (CSV)</button></>}
        </>
      ) : (
        <>
          <p className="muted small">One student per line: roll number, name, email, register number. Students who already have an account are matched by email.</p>
          <input ref={fileRef} type="file" accept=".csv,text/csv" hidden onChange={async (e) => { const f = e.target.files?.[0]; if (f) setCsv(await f.text()); }} />
          <button className="btn small" onClick={() => fileRef.current?.click()}>Choose a CSV file</button>
          <textarea className="textarea mono" style={{ minHeight: 200 }} value={csv} onChange={(e) => setCsv(e.target.value)} aria-label="Student list" />
        </>
      )}
    </Dialog>
  );
}
