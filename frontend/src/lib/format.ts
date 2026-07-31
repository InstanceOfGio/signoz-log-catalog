/**
 * Every number, date and duration the UI shows passes through here. One locale, one
 * set of rules — change LOCALE and the whole app follows, including the thousands
 * separator the design system asks for.
 */

export const LOCALE = 'it-IT';

const numbers = new Intl.NumberFormat(LOCALE);
const compact = new Intl.NumberFormat(LOCALE, { notation: 'compact', maximumFractionDigits: 1 });
const clock = new Intl.DateTimeFormat(LOCALE, {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});
const stamp = new Intl.DateTimeFormat(LOCALE, {
  day: '2-digit',
  month: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

/** 12482 → "12.482". Always monospace at the call site, so columns line up. */
export const count = (n: number | null | undefined): string => numbers.format(n ?? 0);

/** For the big manager-facing figure, where six digits would break the layout. */
export const countCompact = (n: number | null | undefined): string => compact.format(n ?? 0);

export const timeOfDay = (ms: number): string => clock.format(new Date(ms));

export const dateTime = (ms: number): string => stamp.format(new Date(ms));

/** Millisecond precision, the way a log line reads: 14:02:11.482 */
export function logTimestamp(ms: number): string {
  const millis = String(Math.trunc(ms) % 1000).padStart(3, '0');
  return `${timeOfDay(ms)}.${millis}`;
}

/** "ora", "4 min", "2 h", "3 g" — an age, not a sentence. */
export function age(ms: number | null | undefined, now: number = Date.now()): string {
  if (ms == null) return '—';
  const delta = Math.max(0, now - ms);
  if (delta < 90_000) return 'ora';
  if (delta < 3_600_000) return `${Math.round(delta / 60_000)} min`;
  if (delta < 86_400_000) return `${Math.round(delta / 3_600_000)} h`;
  return `${Math.round(delta / 86_400_000)} g`;
}

/** Duration of a fetch run, in the unit that keeps it to one or two digits. */
export function duration(msTotal: number): string {
  if (msTotal < 1000) return `${Math.round(msTotal)} ms`;
  if (msTotal < 60_000) return `${(msTotal / 1000).toFixed(1)} s`;
  return `${Math.round(msTotal / 60_000)} min`;
}

/** Ratio as a signed percentage: 4.4 → "+340%". Null when there is no baseline. */
export function delta(current: number, baseline: number): string | null {
  if (!baseline) return null;
  const pct = Math.round(((current - baseline) / baseline) * 100);
  return `${pct >= 0 ? '+' : ''}${numbers.format(pct)}%`;
}

/** Share of a total, for the per-severity breakdown. */
export function share(part: number, total: number): string {
  if (!total) return '0%';
  return `${numbers.format(Math.round((part / total) * 100))}%`;
}

/** `<input type="datetime-local">` wants local wall-clock time, not an ISO instant. */
export function toDateTimeLocal(ms: number): string {
  const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60_000);
  return d.toISOString().slice(0, 16);
}

export function fromDateTimeLocal(value: string): number {
  return new Date(value).getTime();
}

/**
 * A clustered template carries the masked spans the clusterer produced, written
 * ‹like this›. Splitting instead of replacing keeps the rendering in JSX, so the
 * placeholder is a real element and never an HTML string.
 */
export type TemplatePart = { kind: 'text' | 'placeholder'; value: string };

export function splitTemplate(template: string): TemplatePart[] {
  const parts: TemplatePart[] = [];
  const re = /‹([^›]{1,40})›/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(template)) !== null) {
    if (m.index > last) parts.push({ kind: 'text', value: template.slice(last, m.index) });
    parts.push({ kind: 'placeholder', value: m[1] ?? '' });
    last = m.index + m[0].length;
  }
  if (last < template.length) parts.push({ kind: 'text', value: template.slice(last) });
  return parts;
}
