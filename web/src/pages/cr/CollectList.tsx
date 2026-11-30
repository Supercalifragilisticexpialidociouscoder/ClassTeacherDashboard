import { ChevronRight } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useApi } from '../../api';
import { useAuth } from '../../auth';
import { TYPE_LABEL, classShort, dueText, isPhysical, plural, shortDay } from '../../format';
import { Empty, ErrorState, Loading, Section } from '../../ui';
import { SpotCard, Stat } from '../../ui/dash';

export function CollectList() {
  const { me } = useAuth();
  const q = useApi<{ tasks: any[]; now: string }>('/tasks?as=cr');
  const scope = (me?.scopes.cr ?? []).map((s) => `${classShort(s.classLabel)} · ${s.subjectCode ?? 'all subjects'}`).join('; ');
  if (q.isLoading) return <main className="page wide"><Loading /></main>;
  if (q.error) return <main className="page wide"><ErrorState error={q.error} retry={q.refetch} /></main>;
  const now = q.data!.now;
  // Lab practicals are between each student and the teacher; CRs only handle hand-ins and presentations.
  const live = q.data!.tasks.filter((t) => (t.status === 'published' || t.status === 'closed') && t.type !== 'lab');
  const byDue = (a: any, b: any) => +new Date(a.effective_deadline) - +new Date(b.effective_deadline);
  const handIns = live.filter((t) => isPhysical(t.type) && t.status === 'published').sort(byDue);
  const ppts = live.filter((t) => t.type === 'ppt' && t.status === 'published').sort(byDue);
  const closed = live.filter((t) => t.status === 'closed');
  const missingOf = (t: any) => t.student_count - (t.collected ?? 0);
  const toCheckOf = (t: any) => (t.type === 'record' ? Math.max(0, (t.collected ?? 0) - (t.verified ?? 0) - (t.corrections ?? 0)) : 0);
  const toCollect = handIns.reduce((n, t) => n + missingOf(t), 0);
  const expected = handIns.reduce((n, t) => n + t.student_count, 0);
  const toCheck = handIns.reduce((n, t) => n + toCheckOf(t), 0);
  const fixes = handIns.reduce((n, t) => n + (t.corrections ?? 0), 0);
  const groupsMissing = ppts.filter((t) => t.allocation_published).reduce((n, t) => n + t.groups_total - (t.groups_submitted ?? 0), 0);
  const next = handIns.find((t) => missingOf(t) > 0 || toCheckOf(t) > 0);

  const row = (t: any) => {
    const physical = isPhysical(t.type);
    const d = shortDay(t.effective_deadline, now);
    const line = physical
      ? `${t.collected ?? 0} of ${t.student_count} handed in${toCheckOf(t) ? ` · ${toCheckOf(t)} to check` : ''}`
      : t.allocation_published ? `${t.groups_submitted ?? 0} of ${t.groups_total} uploaded` : 'Topics not assigned yet';
    return (
      <li key={t.id}>
        <Link to={`/collect/${t.id}`} className="item">
          <div className="when">{d.day}<small>{d.time}</small></div>
          <div className="item-main"><div className="item-title">{t.title}</div><div className="item-meta">{t.subject_code} · {TYPE_LABEL[t.type]} · {line}</div></div>
          <ChevronRight className="chevron" />
        </Link>
      </li>
    );
  };

  return (
    <main className="page wide">
      <div className="hero">
        <section className="hero-main">
          <div className="hero-head">
            <div><h1>Collect</h1><p>Class representative · {scope}. {toCollect ? `${plural(toCollect, 'hand-in')} still to collect.` : 'Everything open has been collected.'}</p></div>
          </div>
          <div className="stats">
            <Stat tilt label="Still to collect" value={toCollect} meter={[expected - toCollect, Math.max(expected, 1)]} pill={{ text: `across ${plural(handIns.length, 'task')}` }} />
            <Stat label="Records to check" value={toCheck} meter={[toCheck, Math.max(toCheck + 1, 10)]} dotColor="var(--violet-2)" pill={{ text: toCheck ? 'Check before the teacher marks' : 'Nothing to check', tone: toCheck ? 'info' : 'ok' }} />
            <Stat label="Sent back for changes" value={fixes} pill={{ text: fixes ? 'Waiting for students' : 'None', tone: fixes ? 'warn' : 'ok' }} />
            <Stat label="Groups without upload" value={groupsMissing} pill={{ text: `${plural(ppts.length, 'presentation')} open`, tone: 'info' }} />
          </div>
        </section>
        <SpotCard tag="Collect next" title={next ? next.title : 'Nothing to collect right now'}
          items={handIns.filter((t) => missingOf(t) > 0 || toCheckOf(t) > 0).slice(0, 2).map((t) => ({ to: `/collect/${t.id}`, title: `${t.subject_code} · ${missingOf(t)} not handed in`, meta: dueText(t.effective_deadline, now) }))}
          action={next ? { to: `/collect/${next.id}`, label: 'Open register' } : undefined} />
      </div>

      <div className="stack" style={{ marginTop: 20 }}>
        <Section title="Hand-ins" count={handIns.length}>
          {handIns.length ? <ul className="list">{handIns.map(row)}</ul> : <Empty title="Nothing to collect right now" />}
        </Section>
        {ppts.length > 0 && <Section title="Presentations" count={ppts.length}><ul className="list">{ppts.map(row)}</ul></Section>}
        {closed.length > 0 && (
          <Section title="Closed" count={closed.length}>
            <details className="more"><summary>Show closed tasks</summary><ul className="list">{closed.map(row)}</ul></details>
          </Section>
        )}
      </div>
    </main>
  );
}
