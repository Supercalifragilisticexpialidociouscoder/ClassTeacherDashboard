import { X } from 'lucide-react';
import { useState } from 'react';
import { useParams } from 'react-router-dom';
import { api, useAction, useApi } from '../../api';
import { className } from '../../format';
import { Button, Confirm, Dialog, ErrorState, Errors, Field, Loading, PageHead, Section, useToast } from '../../ui';

export function ClassSettings() {
  const { id = '' } = useParams();
  const toast = useToast();
  const q = useApi<any>(`/classes/${id}/mappings`);
  const inv = [`/classes/${id}`];
  const removeTeacher = useAction((b: any) => api.del(`/classes/${id}/subject-teachers`, b), inv);
  const removeCr = useAction((aid: string) => api.del(`/classes/${id}/crs/${aid}`), inv);
  const [assign, setAssign] = useState<any>(null);
  const [addCr, setAddCr] = useState(false);
  const [removing, setRemoving] = useState<null | { label: string; run: () => void }>(null);
  if (q.isLoading) return <main className="page"><Loading /></main>;
  if (q.error) return <main className="page"><ErrorState error={q.error} retry={q.refetch} /></main>;
  const d = q.data;

  return (
    <main className="page">
      <PageHead back={{ to: `/class/${id}`, label: className(d.class.department_code, d.class.name) }} title="Teachers & CRs" />
      <Section title="Subject teachers">
        <ul className="list">
          {d.subjects.map((s: any) => (
            <li key={s.class_subject_id} className="item wrap">
              <div className="item-main">
                <div className="item-title">{s.code} {s.name}</div>
                <div className="chips" style={{ marginTop: 6 }}>
                  {s.teachers.length ? s.teachers.map((t: any) => (
                    <span key={t.teacherId} className="chip">{t.name}{!t.canFinalize ? ' (can’t finalise)' : ''}
                      <button className="icon-btn" style={{ width: 24, height: 24 }} aria-label={`Remove ${t.name} from ${s.code}`}
                        onClick={() => setRemoving({ label: `Remove ${t.name} from ${s.code}?`, run: () => removeTeacher.mutate({ classSubjectId: s.class_subject_id, teacherId: t.teacherId }, { onSuccess: () => toast.ok('Removed'), onError: toast.error }) })}><X /></button>
                    </span>
                  )) : <span className="small" style={{ color: 'var(--warn)' }}>No teacher</span>}
                </div>
              </div>
              <div className="item-side"><button className="btn small" onClick={() => setAssign(s)}>Assign</button></div>
            </li>
          ))}
        </ul>
      </Section>
      <Section title="Class representatives" action={<button className="btn small" onClick={() => setAddCr(true)}>Add CR</button>}>
        {!d.crs.length ? <div className="empty">No CRs yet.</div> : (
          <ul className="list">
            {d.crs.map((r: any) => (
              <li key={r.id} className="item">
                <div className="item-main">
                  <div className="item-title">{r.name}</div>
                  <div className="item-meta">{r.subject_code ?? 'All subjects'}{r.can_upload_on_behalf ? ' · can upload for groups' : ''}{r.can_finalize_marks ? ' · can finalise marks' : ''}{!r.role_granted ? ' · CR role removed' : ''}</div>
                </div>
                <button className="icon-btn" aria-label={`Remove ${r.name}`} onClick={() => setRemoving({ label: `Remove ${r.name} as CR${r.subject_code ? ` for ${r.subject_code}` : ''}?`, run: () => removeCr.mutate(r.id, { onSuccess: () => toast.ok('Removed'), onError: toast.error }) })}><X /></button>
              </li>
            ))}
          </ul>
        )}
      </Section>
      {assign && <AssignTeacher classId={id} subject={assign} candidates={d.teacherCandidates} canSetFinalize={d.canSetFinalize} onClose={() => setAssign(null)} />}
      {addCr && <AddCr classId={id} subjects={d.subjects} candidates={d.crCandidates} canSetFinalize={d.canSetFinalize} onClose={() => setAddCr(false)} />}
      <Confirm open={!!removing} onClose={() => setRemoving(null)} title={removing?.label ?? ''} confirm="Remove" danger text="Work they already recorded stays."
        onConfirm={() => { removing?.run(); setRemoving(null); }} />
    </main>
  );
}

function AssignTeacher({ classId, subject, candidates, canSetFinalize, onClose }: { classId: string; subject: any; candidates: any[]; canSetFinalize: boolean; onClose: () => void }) {
  const toast = useToast();
  const [teacherId, setTeacherId] = useState('');
  const [canFinalize, setCanFinalize] = useState(true);
  const save = useAction(() => api.post(`/classes/${classId}/subject-teachers`, { classSubjectId: subject.class_subject_id, teacherId, canFinalize }), [`/classes/${classId}`]);
  return (
    <Dialog open onClose={onClose} title={`Teacher for ${subject.code}`} footer={<><button className="btn" onClick={onClose}>Cancel</button>
      <Button className="primary" busy={save.isPending} disabled={!teacherId} onClick={() => save.mutate(undefined, { onSuccess: () => { toast.ok('Assigned'); onClose(); } })}>Assign</Button></>}>
      <Errors error={save.error} />
      <Field label="Teacher">{(id) => (
        <select id={id} className="select" value={teacherId} onChange={(e) => setTeacherId(e.target.value)}>
          <option value="">Choose</option>
          {candidates.filter((c) => !subject.teachers.some((t: any) => t.teacherId === c.id)).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      )}</Field>
      {canSetFinalize && <label className="check"><input type="checkbox" checked={canFinalize} onChange={(e) => setCanFinalize(e.target.checked)} /> Can finalise marks</label>}
    </Dialog>
  );
}

function AddCr({ classId, subjects, candidates, canSetFinalize, onClose }: { classId: string; subjects: any[]; candidates: any[]; canSetFinalize: boolean; onClose: () => void }) {
  const toast = useToast();
  const [userId, setUserId] = useState('');
  const [subject, setSubject] = useState('');
  const [upload, setUpload] = useState(false);
  const [finalize, setFinalize] = useState(false);
  const save = useAction(() => api.post(`/classes/${classId}/crs`, { userId, classSubjectId: subject || null, canUploadOnBehalf: upload, canFinalizeMarks: finalize }), [`/classes/${classId}`]);
  const chosen = candidates.find((c) => c.id === userId);
  return (
    <Dialog open onClose={onClose} title="Add a class representative" footer={<><button className="btn" onClick={onClose}>Cancel</button>
      <Button className="primary" busy={save.isPending} disabled={!userId || (chosen && !chosen.has_cr_role)} onClick={() => save.mutate(undefined, { onSuccess: () => { toast.ok('CR added'); onClose(); } })}>Add</Button></>}>
      <Errors error={save.error} />
      <Field label="Student">{(id) => (
        <select id={id} className="select" value={userId} onChange={(e) => setUserId(e.target.value)}>
          <option value="">Choose a student</option>
          {candidates.map((c) => <option key={c.id} value={c.id}>{c.name} · {c.roll_number}</option>)}
        </select>
      )}</Field>
      {chosen && !chosen.has_cr_role && <div className="note warn">The college office needs to give this student the CR role first.</div>}
      <Field label="Responsible for">{(id) => (
        <select id={id} className="select" value={subject} onChange={(e) => setSubject(e.target.value)}>
          <option value="">All subjects</option>
          {subjects.map((s) => <option key={s.class_subject_id} value={s.class_subject_id}>{s.code} {s.name} only</option>)}
        </select>
      )}</Field>
      <label className="check"><input type="checkbox" checked={upload} onChange={(e) => setUpload(e.target.checked)} /> Can upload presentations for a group</label>
      {canSetFinalize && <label className="check"><input type="checkbox" checked={finalize} onChange={(e) => setFinalize(e.target.checked)} /> Can finalise marks (rare)</label>}
    </Dialog>
  );
}
