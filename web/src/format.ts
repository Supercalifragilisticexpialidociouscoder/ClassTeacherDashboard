let academicTz = 'Asia/Kolkata';
export const setAcademicTimezone = (tz: string) => { academicTz = tz; };
export const getAcademicTimezone = () => academicTz;

const dtf = (opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-IN', { timeZone: academicTz, ...opts });

export function fmtDateTime(v: string | Date | null | undefined, withZone = false): string {
  if (!v) return '—';
  return dtf({ day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', ...(withZone ? { timeZoneName: 'short' } : {}) }).format(new Date(v));
}

export function fmtDate(v: string | Date | null | undefined): string {
  if (!v) return '—';
  return dtf({ day: '2-digit', month: 'short', year: 'numeric' }).format(new Date(v));
}

export function fmtRelative(v: string | Date | null | undefined, now = Date.now()): string {
  if (!v) return '';
  const diff = new Date(v).getTime() - now;
  const abs = Math.abs(diff);
  const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
  if (abs < 60_000) return diff >= 0 ? 'in under a minute' : 'just now';
  if (abs < 3_600_000) return rtf.format(Math.round(diff / 60_000), 'minute');
  if (abs < 86_400_000) return rtf.format(Math.round(diff / 3_600_000), 'hour');
  return rtf.format(Math.round(diff / 86_400_000), 'day');
}

export function fmtBytes(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = Number(n);
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v < 10 && i ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}

export function fmtDuration(seconds: number): string {
  if (!seconds) return '';
  const h = Math.floor(seconds / 3600);
  if (h >= 24) return `${Math.floor(h / 24)}d ${h % 24}h`;
  if (h >= 1) return `${h}h ${Math.floor((seconds % 3600) / 60)}m`;
  return `${Math.max(1, Math.round(seconds / 60))}m`;
}

/** Offset (minutes) of the academic timezone from UTC at a given instant. */
function tzOffset(date: Date, tz: string): number {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(date);
  const get = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  return (Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second')) - date.getTime()) / 60_000;
}

/** ISO instant -> value for <input type="datetime-local"> expressed in the academic timezone. */
export function toInputValue(v: string | Date | null | undefined): string {
  if (!v) return '';
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: academicTz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(v));
  const get = (t: string) => parts.find((p) => p.type === t)!.value;
  return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}`;
}

/** <input type="datetime-local"> value interpreted in the academic timezone -> ISO instant (UTC). */
export function fromInputValue(value: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value);
  if (!m) return null;
  const naive = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  let utc = naive - tzOffset(new Date(naive), academicTz) * 60_000;
  utc = naive - tzOffset(new Date(utc), academicTz) * 60_000;
  return new Date(utc).toISOString();
}

export const ROLE_LABEL: Record<string, string> = {
  student: 'Student', cr: 'Class representative', subject_teacher: 'Subject teacher', class_teacher: 'Class teacher', admin: 'Administrator',
};

export const TYPE_LABEL: Record<string, string> = { ppt: 'Presentation', assignment: 'Assignment', record: 'Record', lab: 'Lab practical' };

/** Assignments and records are handed in on paper and collected by the CR. */
export const isPhysical = (type: string) => type === 'assignment' || type === 'record';

type Tone = 'ok' | 'warn' | 'bad' | 'info' | '';

/** "Fri, 5 Dec, 11:59 pm" in the academic timezone. */
export function fmtShort(v: string | Date | null | undefined): string {
  if (!v) return '—';
  return dtf({ weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(v));
}

export const dayKey = (d: Date) => dtf({ year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const timeOf = (d: Date) => dtf({ hour: 'numeric', minute: '2-digit' }).format(d);

/** Human due-date text: "Due today, 5:00 pm", "Due tomorrow, 9:00 am", "Due Fri, 5 Dec", "Was due 3 Dec". */
export function dueText(deadline: string | Date, now: string | Date = new Date()): string {
  const d = new Date(deadline);
  const n = new Date(now);
  if (d.getTime() < n.getTime()) return `Was due ${dtf({ day: 'numeric', month: 'short' }).format(d)}`;
  if (dayKey(d) === dayKey(n)) return `Due today, ${timeOf(d)}`;
  if (dayKey(d) === dayKey(new Date(n.getTime() + 86_400_000))) return `Due tomorrow, ${timeOf(d)}`;
  if (d.getTime() - n.getTime() < 6 * 86_400_000) return `Due ${dtf({ weekday: 'long' }).format(d)}, ${timeOf(d)}`;
  return `Due ${dtf({ weekday: 'short', day: 'numeric', month: 'short' }).format(d)}`;
}

/** The student-facing word for a work status. */
export const WORK: Record<string, { label: string; tone: Tone }> = {
  awaiting_allocation: { label: 'Topic not assigned yet', tone: '' },
  pending: { label: 'To do', tone: 'info' },
  overdue: { label: 'Overdue', tone: 'warn' },
  missing: { label: 'Missing', tone: 'bad' },
  submitted: { label: 'Submitted', tone: 'ok' },
  late: { label: 'Submitted late', tone: 'warn' },
  submitted_late: { label: 'Submitted late', tone: 'warn' },
  returned: { label: 'Needs changes', tone: 'warn' },
  approved: { label: 'Approved', tone: 'ok' },
  collected: { label: 'Handed in', tone: 'ok' },
  verified: { label: 'Checked', tone: 'ok' },
  correction_required: { label: 'Needs changes', tone: 'warn' },
  not_collected: { label: 'Not handed in', tone: '' },
};

export const TASK_STATUS: Record<string, { label: string; tone: Tone }> = {
  draft: { label: 'Draft', tone: '' },
  published: { label: 'Open', tone: 'info' },
  closed: { label: 'Closed', tone: '' },
  cancelled: { label: 'Cancelled', tone: 'bad' },
};

export const MARK_STATUS: Record<string, { label: string; tone: Tone }> = {
  draft: { label: 'Draft', tone: '' },
  reviewed: { label: 'Reviewed', tone: 'info' },
  finalized: { label: 'Final', tone: 'ok' },
};

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "CSE CSE-A (2026-27)" -> "CSE-A": drops the year and a repeated department prefix. */
export function classShort(label: string): string {
  const noYear = label.replace(/\s*\(.*\)\s*$/, '');
  const m = /^(\S+)\s+(\1\b.*)$/i.exec(noYear);
  return m ? m[2] : noYear;
}
export const className = (dept: string, name: string) => (name.toUpperCase().startsWith(dept.toUpperCase()) ? name : `${dept} ${name}`);

const SKIP = new Set(['dr.', 'dr', 'prof.', 'prof', 'mr.', 'mrs.', 'ms.', 'of', 'and', 'the', 'lab']);
/** Two-letter initials: people use first + last name ("AR"), subjects the first two words ("CN"). */
export function initials(name: string, kind: 'person' | 'subject' = 'person'): string {
  const words = name.split(/\s+/).filter((w) => w && !SKIP.has(w.toLowerCase()));
  if (!words.length) return '?';
  const second = words.length > 1 ? (kind === 'person' ? words[words.length - 1] : words[1]) : words[0].slice(1);
  return (words[0][0] + (second[0] ?? '')).toUpperCase();
}

/** Monday-to-Sunday of the current week in the academic timezone. */
export function weekDays(now: string | Date = new Date()) {
  const n = new Date(now);
  const weekday = dtf({ weekday: 'short' }).format(n);
  const offset = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(weekday);
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(n.getTime() + (i - offset) * 86_400_000);
    return { key: dayKey(d), name: dtf({ weekday: 'short' }).format(d), date: dtf({ day: 'numeric' }).format(d), today: i === offset };
  });
}

/** Short date for list rows: "Today", "Tomorrow", "Thu", or "10 Dec". */
export function shortDay(v: string | Date, now: string | Date = new Date()): { day: string; time: string } {
  const d = new Date(v);
  const n = new Date(now);
  const time = dtf({ hour: 'numeric', minute: '2-digit' }).format(d);
  if (dayKey(d) === dayKey(n)) return { day: 'Today', time };
  if (dayKey(d) === dayKey(new Date(n.getTime() + 86_400_000))) return { day: 'Tmrw', time };
  if (Math.abs(d.getTime() - n.getTime()) < 6 * 86_400_000 && d > n) return { day: dtf({ weekday: 'short' }).format(d), time };
  return { day: dtf({ day: 'numeric', month: 'short' }).format(d), time };
}

export function greeting(now: string | Date = new Date()): string {
  const h = Number(dtf({ hour: 'numeric', hourCycle: 'h23' }).format(new Date(now)));
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

export function fmtLongDate(v: string | Date = new Date()): string {
  return dtf({ weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(v));
}
