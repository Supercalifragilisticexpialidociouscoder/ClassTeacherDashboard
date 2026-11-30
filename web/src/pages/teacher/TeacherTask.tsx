import { Pencil } from 'lucide-react';
import { Link, useParams } from 'react-router-dom';
import { useApi } from '../../api';
import { useAuth } from '../../auth';
import { TASK_STATUS, TYPE_LABEL, className } from '../../format';
import { ErrorState, Loading, PageHead, Pill } from '../../ui';
import { GroupStatus } from '../cr/GroupStatus';
import { Register } from '../cr/Register';
import { LabStepsStep } from './LabSteps';
import { LabSubmissions } from './LabSubmissions';
import { MarksStep } from './MarksStep';
import { SetupStep } from './SetupStep';
import { TopicsStep } from './TopicsStep';

export function TeacherTask() {
  const { id = '', step } = useParams();
  const { has } = useAuth();
  const q = useApi<any>(`/tasks/${id}`);
  if (q.isLoading) return <main className="page"><Loading /></main>;
  if (q.error) return <main className="page"><ErrorState error={q.error} retry={q.refetch} /></main>;
  const d = q.data;
  const t = d.task;
  const p = d.perms;
  const ppt = t.type === 'ppt';
  const lab = t.type === 'lab';
  const published = t.status !== 'draft';

  const steps = [
    { key: 'setup', label: 'Set up', done: published },
    ...(ppt ? [{ key: 'topics', label: 'Topics', done: d.allocationPublished }] : []),
    ...(lab ? [{ key: 'steps', label: 'Steps', done: d.steps.length > 0 }] : []),
    { key: 'work', label: ppt ? 'Uploads' : lab ? 'Submissions' : t.type === 'record' ? 'Hand-ins & checks' : 'Hand-ins', done: t.status === 'closed' },
    ...(p.viewMarks ? [{ key: 'marks', label: 'Marks', done: false }] : []),
  ];
  const next = lab && !d.steps.length ? 'steps' : !published ? 'setup' : ppt && !d.allocationPublished ? 'topics' : t.status === 'closed' && p.viewMarks ? 'marks' : 'work';
  const active = steps.some((s) => s.key === step) ? step! : next;
  const home = has('subject_teacher') ? (has('student') ? '/teaching' : '/') : has('class_teacher') ? '/class' : '/admin';
  const st = TASK_STATUS[t.status];

  return (
    <main className="page">
      <PageHead back={{ to: home, label: has('subject_teacher') ? 'Teaching' : has('class_teacher') ? 'My class' : 'Admin' }} title={t.title}
        sub={<>{t.subject_code} · {className(t.department_code, t.class_name)} · {TYPE_LABEL[t.type]} · <Pill tone={st.tone}>{st.label}</Pill></>}
        actions={p.manage && t.status !== 'cancelled' && <Link to={`/manage/${id}/edit`} className="btn small"><Pencil /> Edit</Link>} />
      {t.status === 'cancelled' && <div className="note bad" style={{ marginBottom: 16 }}>Cancelled{t.cancel_reason ? `: ${t.cancel_reason}` : ''}</div>}

      <nav className="steps" aria-label="Steps">
        {steps.map((s, i) => (
          <Link key={s.key} to={`/manage/${id}/${s.key}`} className={`${active === s.key ? 'active' : ''} ${s.done ? 'done' : ''}`} aria-current={active === s.key ? 'step' : undefined}>
            <span className="n">{s.done ? '✓' : i + 1}</span>{s.label}
          </Link>
        ))}
      </nav>

      {active === 'setup' && <SetupStep detail={d} />}
      {active === 'topics' && <TopicsStep detail={d} />}
      {active === 'steps' && <LabStepsStep detail={d} />}
      {active === 'work' && (!published ? <div className="note">Publish the task first. Students can’t see it yet.</div>
        : ppt ? (d.allocationPublished ? <GroupStatus task={t} canManage={p.manage} canUploadForGroup={false} /> : <div className="note">Assign topics first.</div>)
          : lab ? <LabSubmissions detail={d} /> : <Register taskId={id} type={t.type} />)}
      {active === 'marks' && <MarksStep detail={d} />}
    </main>
  );
}
