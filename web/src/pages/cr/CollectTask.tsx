import { useParams } from 'react-router-dom';
import { api, useAction, useApi } from '../../api';
import { TYPE_LABEL, dueText, fmtShort } from '../../format';
import { Button, ErrorState, Loading, PageHead, useToast } from '../../ui';
import { GroupStatus } from './GroupStatus';
import { Register } from './Register';

export function CollectTask() {
  const { id = '' } = useParams();
  const toast = useToast();
  const q = useApi<any>(`/tasks/${id}`);
  const remind = useAction(() => api.post(`/tasks/${id}/reminders`, {}), []);
  if (q.isLoading) return <main className="page"><Loading /></main>;
  if (q.error) return <main className="page"><ErrorState error={q.error} retry={q.refetch} /></main>;
  const { task: t, perms } = q.data;
  const closed = new Date(q.data.now) > new Date(t.final_cutoff);

  return (
    <main className="page">
      <PageHead back={{ to: '/collect', label: 'Collect' }} title={t.title}
        sub={`${t.subject_code} · ${TYPE_LABEL[t.type]} · ${closed ? `Closed ${fmtShort(t.final_cutoff)}` : dueText(t.effective_deadline, q.data.now)}`}
        actions={t.status === 'published' && t.type !== 'lab' && (
          <Button className="small" busy={remind.isPending} onClick={() => remind.mutate(undefined, {
            onSuccess: (r: any) => toast.ok(r.sent ? `Reminded ${r.sent} student(s)` : 'Everyone pending was already reminded today'), onError: toast.error,
          })}>Remind pending</Button>
        )} />
      {t.type === 'ppt' ? <GroupStatus task={t} canManage={false} canUploadForGroup={perms.submitOnBehalf} />
        : t.type === 'lab' ? <div className="note">Lab practicals are submitted by each student and reviewed by the teacher. There’s nothing to collect.</div>
          : <Register taskId={id} type={t.type} />}
    </main>
  );
}
