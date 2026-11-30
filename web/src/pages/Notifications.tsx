import { Link } from 'react-router-dom';
import { api, useAction, useApi } from '../api';
import { fmtRelative } from '../format';
import { Empty, ErrorState, Loading, PageHead, Section } from '../ui';

export function Notifications() {
  const q = useApi<{ notifications: any[]; unread: number }>('/notifications?limit=60');
  const readAll = useAction(() => api.post('/notifications/read-all'), ['/notifications']);
  const readOne = useAction((id: string) => api.post(`/notifications/${id}/read`), ['/notifications']);
  const list = q.data?.notifications ?? [];

  return (
    <main className="page">
      <PageHead title="Notifications" actions={q.data?.unread ? <button className="btn small" onClick={() => readAll.mutate()}>Mark all read</button> : null} />
      <Section>
        {q.isLoading ? <Loading /> : q.error ? <ErrorState error={q.error} retry={q.refetch} /> : list.length === 0 ? <Empty title="No notifications" /> : (
          <ul className="list">
            {list.map((n) => (
              <li key={n.id}>
                <Link to={n.link ?? '/notifications'} className="item" onClick={() => !n.read_at && readOne.mutate(n.id)}>
                  <div className="item-main">
                    <div className="item-title" style={{ fontWeight: n.read_at ? 400 : 600 }}>{n.title}</div>
                    {n.body && <div className="item-meta">{n.body}</div>}
                  </div>
                  <div className="item-side stack-sm">
                    <span className="small muted nowrap">{fmtRelative(n.created_at)}</span>
                    {!n.read_at && <span className="pill info">New</span>}
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </main>
  );
}
