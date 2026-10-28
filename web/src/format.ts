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

export const TYPE_LABEL: Record<string, string> = { ppt: 'PPT presentation', assignment: 'Assignment', record: 'Observation record' };

type Tone = 'success' | 'warning' | 'danger' | 'info' | 'neutral';
export const STATUS: Record<string, { label: string; tone: Tone }> = {
  // work status
  awaiting_allocation: { label: 'Awaiting allocation', tone: 'neutral' },
  pending: { label: 'Pending', tone: 'info' },
  overdue: { label: 'Overdue', tone: 'warning' },
  missing: { label: 'Not submitted', tone: 'danger' },
  submitted: { label: 'Submitted', tone: 'success' },
  late: { label: 'Submitted late', tone: 'warning' },
  submitted_late: { label: 'Submitted late', tone: 'warning' },
  returned: { label: 'Returned for correction', tone: 'warning' },
  collected: { label: 'Collected', tone: 'success' },
  verified: { label: 'Checked', tone: 'success' },
  correction_required: { label: 'Needs correction', tone: 'warning' },
  not_collected: { label: 'Not collected', tone: 'neutral' },
  // task status
  draft: { label: 'Draft', tone: 'neutral' },
  published: { label: 'Open', tone: 'info' },
  closed: { label: 'Closed', tone: 'neutral' },
  cancelled: { label: 'Cancelled', tone: 'danger' },
  // marks
  reviewed: { label: 'Reviewed', tone: 'info' },
  finalized: { label: 'Finalized', tone: 'success' },
};

export const titleCase = (s: string) => s.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
