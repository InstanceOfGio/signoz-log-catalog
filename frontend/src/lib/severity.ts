/**
 * The six severity levels of the design system, in escalation order. This is a fixed,
 * known set: the source is never asked for it. Logs that arrive with an unknown or
 * empty severity fall back to `unknown`, which reads as a neutral level rather than
 * silently being drawn as info.
 */

export const SEVERITIES = ['TRACE', 'DEBUG', 'INFO', 'WARN', 'ERROR', 'FATAL'] as const;

export type Severity = (typeof SEVERITIES)[number];

const SEVERITY_SET = new Set<string>(SEVERITIES);

/** Colour comes from a token, never a literal, so light theme follows for free. */
const COLOR_VAR: Record<Severity | 'unknown', string> = {
  TRACE: 'var(--sev-trace)',
  DEBUG: 'var(--sev-debug)',
  INFO: 'var(--sev-info)',
  WARN: 'var(--sev-warn)',
  ERROR: 'var(--sev-error)',
  FATAL: 'var(--sev-fatal)',
  unknown: 'var(--fg-2)',
};

/** What each level means operationally — shown in the legend, not invented per screen. */
export const SEVERITY_MEANING: Record<Severity, string> = {
  TRACE: 'rumore di fondo, nascosto per default',
  DEBUG: 'solo in indagine',
  INFO: 'stato normale del sistema',
  WARN: 'degrado, non ancora impatto',
  ERROR: 'impatto utente, azione richiesta',
  FATAL: 'processo morto, paga l’on-call',
};

export function isSeverity(value: string): value is Severity {
  return SEVERITY_SET.has(value.toUpperCase());
}

export function normalizeSeverity(value: string | null | undefined): Severity | 'unknown' {
  if (!value) return 'unknown';
  const up = value.toUpperCase();
  return SEVERITY_SET.has(up) ? (up as Severity) : 'unknown';
}

export function severityColor(value: string | null | undefined): string {
  return COLOR_VAR[normalizeSeverity(value)];
}

/** Rank for sorting: higher is worse. Unknown sits below trace, not above error. */
export function severityRank(value: string | null | undefined): number {
  const s = normalizeSeverity(value);
  return s === 'unknown' ? -1 : SEVERITIES.indexOf(s);
}

/** Levels excluded from a fetch by default: the two that are pure volume. */
export const DEFAULT_EXCLUDED: Severity[] = ['INFO', 'DEBUG'];
