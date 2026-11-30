import { ArrowUpRight, Clock } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { dayKey, weekDays } from '../format';
import type { Tone } from './index';

/** A row of dots showing a fraction (10 dots by default). */
export function Dots({ done, total, count = 10, color }: { done: number; total: number; count?: number; color?: string }) {
  const on = total > 0 ? Math.round((Math.min(done, total) / total) * count) : 0;
  return (
    <div className="dots" style={color ? ({ '--dot-on': color } as React.CSSProperties) : undefined} aria-hidden>
      {Array.from({ length: count }, (_, i) => <i key={i} className={i < on ? 'on' : ''} />)}
    </div>
  );
}

export function Stat({ label, value, suffix, meter, pill, tilt, to, dotColor }: {
  label: string; value: ReactNode; suffix?: string; meter?: [number, number]; pill?: { text: string; tone?: Tone }; tilt?: boolean; to?: string; dotColor?: string;
}) {
  const body = (
    <>
      <div className="label">{label}</div>
      <div className="value">{value}{suffix && <small>{suffix}</small>}</div>
      {meter && <Dots done={meter[0]} total={meter[1]} count={8} color={dotColor} />}
      {pill && <span className={`pill ${pill.tone ?? ''}`}>{pill.text}</span>}
    </>
  );
  return to ? <Link to={to} className={`stat ${tilt ? 'tilt' : ''}`}>{body}</Link> : <div className={`stat ${tilt ? 'tilt' : ''}`}>{body}</div>;
}

/** The deep violet card that points at the most important next thing. */
export function SpotCard({ tag, title, items, action }: { tag: string; title: string; items: { to: string; title: string; meta: string }[]; action?: { to: string; label: string } }) {
  return (
    <section className="spot spot-card">
      <span className="tag"><Clock />{tag}</span>
      <h2>{title}</h2>
      {items.length > 0 && (
        <ul className="list">
          {items.map((i) => (
            <li key={`${i.to}|${i.title}|${i.meta}`}>
              <Link to={i.to} className="item">
                <div className="item-main"><div className="item-title">{i.title}</div><div className="item-meta">{i.meta}</div></div>
                <ArrowUpRight style={{ width: 18, height: 18, color: '#fff', flexShrink: 0 }} />
              </Link>
            </li>
          ))}
        </ul>
      )}
      {action && <Link to={action.to} className="btn lime block">{action.label}</Link>}
    </section>
  );
}

export function QueueCard({ to, title, meta, done, total, unit }: { to: string; title: string; meta: string; done: number; total: number; unit?: string }) {
  const complete = total > 0 && done >= total;
  return (
    <Link to={to} className="qcard">
      <div className="row">
        <div><div className="t">{title}</div><div className="m">{meta}</div></div>
        <div className={`frac ${complete ? 'done' : ''}`}>{done} / {total}{unit ? <span className="small muted"> {unit}</span> : null}</div>
      </div>
      <div className={`bar ${complete ? 'done' : ''}`}><span style={{ width: `${total ? Math.min(100, (done / total) * 100) : 0}%` }} /></div>
    </Link>
  );
}

export function Tip({ icon, title, text }: { icon?: ReactNode; title: string; text: string }) {
  return <div className="tip"><span className="ic">{icon ?? <Clock />}</span><div><b>{title}</b><span>{text}</span></div></div>;
}

/**
 * This week's deadlines, one card per day. Each dot is a task due that day; filled dots are
 * finished (handed in, or for teachers, closed / fully received).
 */
export function WeekStrip({ items, now, unit = 'due' }: { items: { deadline: string; done: boolean }[]; now: string; unit?: string }) {
  const days = weekDays(now);
  const byDay = new Map<string, { deadline: string; done: boolean }[]>();
  for (const it of items) {
    const k = dayKey(new Date(it.deadline));
    byDay.set(k, [...(byDay.get(k) ?? []), it]);
  }
  return (
    <div className="week">
      {days.map((d) => {
        const list = byDay.get(d.key) ?? [];
        return (
          <div key={d.key} className={`day ${d.today ? 'today' : ''}`}>
            <div className="top"><span>{d.name}</span><span>{d.date}</span></div>
            <div className="n">{list.length}</div>
            <div className="l">{unit}</div>
            <div className="dots">{list.slice(0, 6).map((x, i) => <i key={i} className={x.done ? 'on' : ''} />)}</div>
          </div>
        );
      })}
    </div>
  );
}
