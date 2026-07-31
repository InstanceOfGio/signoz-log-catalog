import type { CSSProperties, ReactNode } from 'react';
import { normalizeSeverity, severityColor } from '../lib/severity';
import styles from './Severity.module.css';

/** The severity colour is passed down as a custom property, so one class covers all six. */
function sev(severity: string | null | undefined): CSSProperties {
  return { '--sev': severityColor(severity) } as CSSProperties;
}

export function SeverityDot({ severity, title }: { severity: string | null | undefined; title?: string }) {
  return <span className={styles.dot} style={sev(severity)} title={title ?? normalizeSeverity(severity)} />;
}

export function SeveritySquare({ severity }: { severity: string | null | undefined }) {
  return <span className={styles.square} style={sev(severity)} aria-hidden="true" />;
}

export function SeverityRail({ severity }: { severity: string | null | undefined }) {
  return <span className={styles.rail} style={sev(severity)} aria-hidden="true" />;
}

export function SeverityLabel({ severity }: { severity: string | null | undefined }) {
  const level = normalizeSeverity(severity);
  return (
    <span className={styles.label} style={sev(severity)}>
      {level === 'unknown' ? '—' : level.toLowerCase()}
    </span>
  );
}

export function SeverityBadge({ severity, children }: { severity: string | null | undefined; children?: ReactNode }) {
  const level = normalizeSeverity(severity);
  return (
    <span className={styles.badge} style={sev(severity)}>
      {level === 'unknown' ? '—' : level.toLowerCase()}
      {children}
    </span>
  );
}

export function Tag({ children, title }: { children: ReactNode; title?: string }) {
  return (
    <span className={styles.tag} title={title}>
      {children}
    </span>
  );
}

/**
 * A signed percentage against the previous window. Direction is coloured, but "stabile"
 * stays neutral: a flat pattern is not news.
 */
export function Trend({ text }: { text: string | null }) {
  if (!text) return <span className={[styles.trend, styles.trendFlat].join(' ')}>stabile</span>;
  const up = !text.startsWith('-');
  return <span className={[styles.trend, up ? styles.trendUp : styles.trendDown].join(' ')}>{text} vs precedente</span>;
}
