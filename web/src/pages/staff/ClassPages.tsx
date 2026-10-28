import { Trash2, UserPlus } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, qs, useAction, useApi } from '../../api';
import { useAuth } from '../../auth';
import { Badge, Button, ConfirmDialog, Dialog, ErrorList, ErrorState, Field, Loading, PageHeader, Panel, Progress, useToast } from '../../components/ui';
import { TYPE_LABEL, fmtDateTime } from '../../format';

function ClassSwitcher({ current, base }: { current: string; base: string }) {
  const { me } = useAuth();
  const navigate = useNavigate();
  const classes = me?.scopes.classTeacher ?? [];
  if (classes.length < 2) return null;
  return (
    <select className="select" style={{ width: 'auto' }} value={current} aria-label="Class" onChange={(e) => navigate(`/classes/${e.target.value}${base}`)}>
      {classes.map((c) => <option key={c.classId} value={c.classId}>{c.classLabel}</option>)}
    </select>
  );
}

export function ClassOverviewPage({ classIdOverride }: { classIdOverride?: string }) {
  const params = useParams();
  const id = classIdOverride ?? params.id!;
  const q = useApi<any>(`/classes/${id}/overview`);
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState error={q.error} retry={q.refetch} />;
  const d = q.data;
  const c = d.class;
  const label = `${c.department_code} ${c.name}`;
  return (
    <>
      <PageHeader title={`${label} — class overview`} sub={`${c.academic_year} · Year ${c.year_of_study}, semester ${c.semester} · ${d.studentCount} students · class teacher: ${d.classTeachers.map((t: any) => t.name).join(', ') || 'none'}`}
        actions={<><ClassSwitcher current={id} base="" /><Link className="btn" to={`/classes/${id}/roster`}>Roster</Link><Link className="btn" to={`/classes/${id}/mappings`}>Mappings</Link></>} />
      <div className="stack">
        <div className="figures">
          <div className="figure"><div className="label">Overdue (late window)</div><div className={`value ${d.queues.overdue ? 'warning-text' : ''}`}>{d.queues.overdue}</div></div>
          <div className="figure"><div className="label">Not submitted (final)</div><div className={`value ${d.queues.missing ? 'danger-text' : ''}`}>{d.queues.missing}</div></div>
          <div className="figure"><div className="label">Late submissions</div><div className="value">{d.queues.late}</div></div>
          <div className="figure"><div className="label">Corrections open</div><div className="value">{d.queues.corrections + d.queues.returnedSubmissions}</div><div className="hint">returned work not yet resubmitted</div></div>
        </div>
        <div className="figures">
          <div className="figure"><div className="label">Records awaiting CR check</div><div className="value">{d.queues.collectedAwaitingCheck}</div></div>
          <div className="figure"><div className="label">Work awaiting grading</div><div className="value">{d.queues.awaitingGrading}</div></div>
          <div className="figure"><div className="label">Draft marks</div><div className="value">{d.queues.draftMarks}</div></div>
          <div className="figure"><div className="label">Awaiting finalization</div><div className="value">{d.queues.awaitingFinalization}</div></div>
        </div>
        <Panel title="Subject-wise progress" sub="Completion counts submitted or collected work across all published tasks of each subject.">
          <div className="table-wrap"><table className="table">
            <thead><tr><th>Subject</th><th>Teacher(s)</th><th className="num">Tasks</th><th>Completion</th><th className="num">Outstanding</th><th className="num">Missing</th><th className="num">Late</th><th className="num">Finalized</th></tr></thead>
            <tbody>{d.subjects.map((s: any) => (
              <tr key={s.class_subject_id}>
                <td>{s.code}<div className="sub">{s.name}</div></td>
                <td className="small">{s.teachers.map((t: any) => t.name).join(', ') || <span className="warning-text">Unassigned</span>}</td>
                <td className="num">{s.taskCount}</td>
                <td>{s.total ? <><Progress value={s.completed} total={s.total} /><div className="sub">{s.completionRate}%</div></> : <span className="faint small">No published tasks</span>}</td>
                <td className="num">{s.outstanding}</td><td className={`num ${s.missing ? 'danger-text' : ''}`}>{s.missing}</td><td className="num">{s.late}</td><td className="num">{s.finalized}</td>
              </tr>
            ))}</tbody>
          </table></div>
        </Panel>
        <div className="grid split">
          <Panel title="Task status" actions={<Link className="btn sm ghost" to="/tasks">All tasks</Link>}>
            {!d.tasks.length ? <div className="empty"><p>No published tasks yet.</p></div> : (
              <div className="table-wrap" style={{ maxHeight: 480 }}><table className="table">
                <thead><tr><th>Task</th><th>Deadline</th><th>Completed</th><th className="num">Missing</th><th className="num">Finalized</th></tr></thead>
                <tbody>{d.tasks.map((t: any) => (
                  <tr key={t.id}>
                    <td><Link to={`/tasks/${t.id}`}>{t.title}</Link><div className="sub">{t.subject_code} · {TYPE_LABEL[t.type]} · <Badge status={t.task_status} /></div></td>
                    <td className="nowrap small">{fmtDateTime(t.effective_deadline)}{new Date(t.effective_deadline).getTime() !== new Date(t.original_deadline).getTime() && <div className="sub">extended</div>}</td>
                    <td><Progress value={t.completed} total={t.total} /></td>
                    <td className={`num ${t.missing ? 'danger-text' : ''}`}>{t.missing}</td><td className="num">{t.finalized}</td>
                  </tr>
                ))}</tbody>
              </table></div>
            )}
          </Panel>
          <div className="stack">
            <Panel title="Class representatives">
              {!d.crs.length ? <div className="empty"><p>No CRs assigned.</p></div> : (
                <div className="table-wrap"><table className="table"><tbody>
                  {d.crs.map((r: any) => <tr key={r.id}><td>{r.name}</td><td className="small">{r.subject_code ?? 'All subjects'}{r.can_upload_on_behalf ? ' · uploads on behalf' : ''}{r.can_finalize_marks ? ' · may finalize' : ''}</td></tr>)}
                </tbody></table></div>
              )}
            </Panel>
            <Panel title="Recent deadline extensions">
              {!d.extensions.length ? <div className="empty"><p>No extensions granted.</p></div> : (
                <ul className="timeline" style={{ padding: '8px 16px' }}>{d.extensions.map((e: any, i: number) => (
                  <li key={i}><div><strong>{e.subject_code}</strong> {e.title}</div><div className="small">{fmtDateTime(e.prev_effective_deadline)} → {fmtDateTime(e.new_effective_deadline)}</div><div className="small muted">{e.reason}</div><div className="when">{e.changed_by_name} · {fmtDateTime(e.changed_at)}</div></li>
                ))}</ul>
              )}
            </Panel>
          </div>
        </div>
      </div>
    </>
  );
}

export function RosterPage() {
  const { id = '' } = useParams();
  const [search, setSearch] = useState('');
  const [withdrawn, setWithdrawn] = useState(false);
  const [historyOf, setHistoryOf] = useState<any>(null);
  const q = useApi<{ full: boolean; students: any[] }>(`/classes/${id}/roster${qs({ q: search || undefined, includeWithdrawn: withdrawn ? 'true' : undefined })}`);
  return (
    <>
      <PageHeader title="Student roster" sub="Per-student counts across all published tasks of this class." actions={<ClassSwitcher current={id} base="/roster" />} />
      <Panel>
        <div className="toolbar">
          <input className="input grow" type="search" placeholder="Search name or roll number" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search students" />
          <label className="check"><input type="checkbox" checked={withdrawn} onChange={(e) => setWithdrawn(e.target.checked)} /> Include withdrawn</label>
          {q.data && <span className="small muted">{q.data.students.length} students</span>}
        </div>
        {q.isLoading ? <Loading /> : q.error ? <ErrorState error={q.error} retry={q.refetch} /> : !q.data!.students.length ? <div className="empty"><p>No students match.</p></div> : (
          <div className="table-wrap" style={{ maxHeight: 680 }}><table className="table">
            <thead><tr><th>Roll number</th><th>Name</th>{q.data!.full && <><th className="hide-sm">Register no.</th><th className="num">Outstanding</th><th className="num">Missing</th><th className="num">Late</th><th className="num">Completed</th><th className="num">Marks final</th><th className="tight" /></>}</tr></thead>
            <tbody>{q.data!.students.map((s) => (
              <tr key={s.enrollment_id}>
                <td className="nowrap">{s.roll_number}</td>
                <td>{s.full_name}{s.status === 'withdrawn' && <div className="sub">withdrawn</div>}{s.email && <div className="sub">{s.email}</div>}</td>
                {q.data!.full && <>
                  <td className="hide-sm small">{s.register_number ?? '—'}</td>
                  <td className="num">{s.stats.outstanding}</td><td className={`num ${s.stats.missing ? 'danger-text' : ''}`}>{s.stats.missing}</td>
                  <td className="num">{s.stats.late}</td><td className="num">{s.stats.completed}</td><td className="num">{s.stats.finalized}</td>
                  <td className="tight"><button className="btn sm" onClick={() => setHistoryOf(s)}>History</button></td>
                </>}
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </Panel>
      {historyOf && <StudentHistoryDialog student={historyOf} onClose={() => setHistoryOf(null)} />}
    </>
  );
}

function StudentHistoryDialog({ student, onClose }: { student: any; onClose: () => void }) {
  const q = useApi<any>(`/reports/student-history?enrollmentId=${student.enrollment_id}`);
  return (
    <Dialog open wide onClose={onClose} title={`Submission history — ${student.roll_number} ${student.full_name}`}>
      {q.isLoading ? <Loading /> : q.error ? <ErrorState error={q.error} /> : !q.data.rows.length ? <p className="muted">No published tasks yet.</p> : (
        <div className="table-wrap" style={{ maxHeight: 460 }}><table className="table">
          <thead><tr><th>Task</th><th>Deadline</th><th>Status</th><th>Submitted / collected</th><th>Mark</th></tr></thead>
          <tbody>{q.data.rows.map((r: any, i: number) => (
            <tr key={i}>
              <td>{r.task_title}<div className="sub">{r.subject_code} · {TYPE_LABEL[r.type]}{r.topic_title ? ` · ${r.topic_title}` : ''}</div></td>
              <td className="nowrap small">{fmtDateTime(r.effective_deadline)}</td>
              <td><Badge status={r.status} /></td>
              <td className="nowrap small">{r.submitted_at ? fmtDateTime(r.submitted_at) : '—'}</td>
              <td className="nowrap">{r.final_score !== '' ? `${r.final_score} / ${r.max_marks}` : '—'}{r.mark_status && <div className="sub">{r.mark_status}</div>}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
      <a className="btn sm" href={`/api/reports/student-history?enrollmentId=${student.enrollment_id}&format=csv`}>Export CSV</a>
    </Dialog>
  );
}

export function MappingsPage() {
  const { id = '' } = useParams();
  const toast = useToast();
  const q = useApi<any>(`/classes/${id}/mappings`);
  const inv = [`/classes/${id}`];
  const [addTeacher, setAddTeacher] = useState<any>(null);
  const [addCr, setAddCr] = useState(false);
  const [removeCr, setRemoveCr] = useState<any>(null);
  const [removeTeacher, setRemoveTeacher] = useState<any>(null);
  const delTeacher = useAction((b: any) => api.del(`/classes/${id}/subject-teachers`, b), inv);
  const delCr = useAction((aid: string) => api.del(`/classes/${id}/crs/${aid}`), inv);
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState error={q.error} retry={q.refetch} />;
  const d = q.data;
  return (
    <>
      <PageHeader title={`Subject & CR mapping — ${d.class.department_code} ${d.class.name}`} sub="Every change is recorded in the audit log. Finalize permissions can only be changed by an administrator." actions={<ClassSwitcher current={id} base="/mappings" />} />
      <div className="stack">
        <Panel title="Subjects and teachers">
          {!d.subjects.length ? <div className="empty"><p>No subjects are offered in this class yet. An administrator adds subjects to a class.</p></div> : (
            <div className="table-wrap"><table className="table">
              <thead><tr><th>Subject</th><th>Teachers</th><th className="num">Tasks</th><th className="tight" /></tr></thead>
              <tbody>{d.subjects.map((s: any) => (
                <tr key={s.class_subject_id}>
                  <td>{s.code}<div className="sub">{s.name}</div></td>
                  <td>{s.teachers.length ? <div className="row" style={{ gap: 6 }}>{s.teachers.map((t: any) => (
                    <span key={t.teacherId} className="badge plain" style={{ height: 'auto', padding: '2px 4px 2px 8px' }}>{t.name}{t.canFinalize ? ' · finalizes' : ''}
                      <button className="btn sm ghost" aria-label={`Remove ${t.name} from ${s.code}`} onClick={() => setRemoveTeacher({ ...t, classSubjectId: s.class_subject_id, code: s.code })}><Trash2 /></button></span>
                  ))}</div> : <span className="warning-text small">No teacher assigned</span>}</td>
                  <td className="num">{s.task_count}</td>
                  <td className="tight"><button className="btn sm" onClick={() => setAddTeacher(s)}><UserPlus /> Assign teacher</button></td>
                </tr>
              ))}</tbody>
            </table></div>
          )}
        </Panel>
        <Panel title="Class representatives" actions={<button className="btn sm" onClick={() => setAddCr(true)}><UserPlus /> Assign CR</button>}>
          {!d.crs.length ? <div className="empty"><p>No CRs assigned to this class.</p></div> : (
            <div className="table-wrap"><table className="table">
              <thead><tr><th>Student</th><th>Scope</th><th>Upload on behalf</th><th>Finalize marks</th><th className="tight" /></tr></thead>
              <tbody>{d.crs.map((r: any) => (
                <tr key={r.id}>
                  <td>{r.name}{!r.role_granted && <div className="sub warning-text">CR role revoked — assignment inactive</div>}</td>
                  <td>{r.subject_code ?? 'All subjects'}</td>
                  <td>{r.can_upload_on_behalf ? <Badge tone="info" label="Yes" /> : 'No'}</td>
                  <td>{r.can_finalize_marks ? <Badge tone="warning" label="Granted" /> : 'No'}</td>
                  <td className="tight"><button className="btn sm ghost" aria-label={`Remove CR assignment for ${r.name}`} onClick={() => setRemoveCr(r)}><Trash2 /></button></td>
                </tr>
              ))}</tbody>
            </table></div>
          )}
        </Panel>
      </div>
      {addTeacher && <AssignTeacherDialog classId={id} subject={addTeacher} candidates={d.teacherCandidates} canSetFinalize={d.canSetFinalize} onClose={() => setAddTeacher(null)} />}
      {addCr && <AssignCrDialog classId={id} subjects={d.subjects} candidates={d.crCandidates} canSetFinalize={d.canSetFinalize} onClose={() => setAddCr(false)} />}
      <ConfirmDialog open={!!removeTeacher} onClose={() => setRemoveTeacher(null)} title="Remove teacher" danger confirmLabel="Remove" busy={delTeacher.isPending}
        body={removeTeacher && `${removeTeacher.name} will lose access to ${removeTeacher.code} for this class, including its tasks and marks.`}
        onConfirm={() => delTeacher.mutate({ classSubjectId: removeTeacher.classSubjectId, teacherId: removeTeacher.teacherId }, { onSuccess: () => { setRemoveTeacher(null); toast.success('Teacher removed'); }, onError: (e) => toast.error(e) })} />
      <ConfirmDialog open={!!removeCr} onClose={() => setRemoveCr(null)} title="Remove CR assignment" danger confirmLabel="Remove" busy={delCr.isPending}
        body={removeCr && `${removeCr.name} will no longer manage collection for ${removeCr.subject_code ?? 'this class'}. Records they already made are kept.`}
        onConfirm={() => delCr.mutate(removeCr.id, { onSuccess: () => { setRemoveCr(null); toast.success('CR assignment removed'); }, onError: (e) => toast.error(e) })} />
    </>
  );
}

function AssignTeacherDialog({ classId, subject, candidates, canSetFinalize, onClose }: { classId: string; subject: any; candidates: any[]; canSetFinalize: boolean; onClose: () => void }) {
  const toast = useToast();
  const [teacherId, setTeacherId] = useState('');
  const [canFinalize, setCanFinalize] = useState(true);
  const save = useAction(() => api.post(`/classes/${classId}/subject-teachers`, { classSubjectId: subject.class_subject_id, teacherId, canFinalize }), [`/classes/${classId}`]);
  return (
    <Dialog open onClose={onClose} title={`Assign teacher — ${subject.code}`} footer={<><button className="btn" onClick={onClose}>Cancel</button><Button className="primary" busy={save.isPending} disabled={!teacherId} onClick={() => save.mutate(undefined, { onSuccess: () => { toast.success('Teacher assigned'); onClose(); } })}>Assign</Button></>}>
      {save.error && <ErrorList error={save.error} />}
      <Field label="Teacher" hint="Only users holding the subject teacher role are listed.">{(fid) => (
        <select id={fid} className="select" value={teacherId} onChange={(e) => setTeacherId(e.target.value)}>
          <option value="">Select a teacher</option>
          {candidates.filter((c) => !subject.teachers.some((t: any) => t.teacherId === c.id)).map((c) => <option key={c.id} value={c.id}>{c.name}{c.employee_code ? ` (${c.employee_code})` : ''}</option>)}
        </select>
      )}</Field>
      {canSetFinalize ? <label className="check"><input type="checkbox" checked={canFinalize} onChange={(e) => setCanFinalize(e.target.checked)} /> May finalize marks for this subject</label>
        : <p className="small faint">New teachers may finalize marks by default; an administrator can change this.</p>}
    </Dialog>
  );
}

function AssignCrDialog({ classId, subjects, candidates, canSetFinalize, onClose }: { classId: string; subjects: any[]; candidates: any[]; canSetFinalize: boolean; onClose: () => void }) {
  const toast = useToast();
  const [userId, setUserId] = useState('');
  const [classSubjectId, setClassSubjectId] = useState('');
  const [upload, setUpload] = useState(false);
  const [finalize, setFinalize] = useState(false);
  const save = useAction(() => api.post(`/classes/${classId}/crs`, { userId, classSubjectId: classSubjectId || null, canUploadOnBehalf: upload, canFinalizeMarks: finalize }), [`/classes/${classId}`]);
  const chosen = candidates.find((c) => c.id === userId);
  return (
    <Dialog open onClose={onClose} title="Assign class representative" footer={<><button className="btn" onClick={onClose}>Cancel</button><Button className="primary" busy={save.isPending} disabled={!userId || (chosen && !chosen.has_cr_role)} onClick={() => save.mutate(undefined, { onSuccess: () => { toast.success('CR assigned'); onClose(); } })}>Assign</Button></>}>
      {save.error && <ErrorList error={save.error} />}
      <Field label="Student">{(fid) => (
        <select id={fid} className="select" value={userId} onChange={(e) => setUserId(e.target.value)}>
          <option value="">Select a student of this class</option>
          {candidates.map((c) => <option key={c.id} value={c.id}>{c.roll_number} — {c.name}{c.has_cr_role ? '' : ' (no CR role)'}</option>)}
        </select>
      )}</Field>
      {chosen && !chosen.has_cr_role && <div className="notice warning">This student does not hold the CR role. An administrator must grant it first.</div>}
      <Field label="Scope">{(fid) => (
        <select id={fid} className="select" value={classSubjectId} onChange={(e) => setClassSubjectId(e.target.value)}>
          <option value="">All subjects of the class</option>
          {subjects.map((s) => <option key={s.class_subject_id} value={s.class_subject_id}>{s.code} {s.name} only</option>)}
        </select>
      )}</Field>
      <label className="check"><input type="checkbox" checked={upload} onChange={(e) => setUpload(e.target.checked)} /> May upload PPT submissions on behalf of groups</label>
      {canSetFinalize && <label className="check"><input type="checkbox" checked={finalize} onChange={(e) => setFinalize(e.target.checked)} /> May finalize marks (separate, exceptional permission)</label>}
    </Dialog>
  );
}
