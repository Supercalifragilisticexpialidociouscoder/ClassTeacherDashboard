import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, qs, useAction, useApi } from '../api';
import { ErrorState, Loading, PageHeader, Panel } from '../components/ui';
import { fmtDateTime, fmtRelative } from '../format';

export function NotificationsPage() {
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [before, setBefore] = useState<string | null>(null);
  const q = useApi<{ notifications: any[]; unread: number }>(`/notifications${qs({ unread: unreadOnly ? 'true' : undefined, limit: 50, before })}`);
  const readAll = useAction(() => api.post('/notifications/read-all'), ['/notifications']);
  const readOne = useAction((id: string) => api.post(`/notifications/${id}/read`), ['/notifications']);
  const list = q.data?.notifications ?? [];

  return (
    <>
      <PageHeader title="Notifications" sub="In-app notifications. The list refreshes when you return to the page; the bell checks every minute."
        actions={<button className="btn" disabled={!q.data?.unread} onClick={() => readAll.mutate()}>Mark all as read</button>} />
      <Panel>
        <div className="toolbar">
          <div className="segmented" role="group" aria-label="Filter">
            <button aria-pressed={!unreadOnly} onClick={() => { setUnreadOnly(false); setBefore(null); }}>All</button>
            <button aria-pressed={unreadOnly} onClick={() => { setUnreadOnly(true); setBefore(null); }}>Unread ({q.data?.unread ?? 0})</button>
          </div>
        </div>
        {q.isLoading ? <Loading /> : q.error ? <ErrorState error={q.error} retry={q.refetch} /> : list.length === 0 ? (
          <div className="empty"><h3>{unreadOnly ? 'No unread notifications' : 'No notifications yet'}</h3><p>Task publications, allocations, deadline changes, collections and marks appear here.</p></div>
        ) : (
          <div>
            {list.map((n) => (
              <div key={n.id} className={`notif ${n.read_at ? '' : 'unread'}`} style={{ display: 'flex', gap: 12, justifyContent: 'space-between' }}>
                <div style={{ minWidth: 0 }}>
                  <div className="t">{n.link ? <Link to={n.link} onClick={() => !n.read_at && readOne.mutate(n.id)}>{n.title}</Link> : n.title}</div>
                  {n.body && <div className="b">{n.body}</div>}
                  <div className="w" title={fmtDateTime(n.created_at, true)}>{fmtRelative(n.created_at)} · {fmtDateTime(n.created_at)}</div>
                </div>
                {!n.read_at && <button className="btn sm ghost" onClick={() => readOne.mutate(n.id)}>Mark read</button>}
              </div>
            ))}
            {list.length === 50 && (
              <div className="pager"><span /><button className="btn sm" onClick={() => setBefore(list[list.length - 1].created_at)}>Older</button></div>
            )}
          </div>
        )}
      </Panel>
    </>
  );
}
