import type { CSSProperties, ReactNode } from 'react';
import { Overline, Panel, PanelHeader } from '../components/Panel';
import { copy } from '../lib/copy';
import { age, count, share } from '../lib/format';
import { SEVERITIES, severityColor } from '../lib/severity';
import type { Digest, FetchRunRow, StatsRow } from '../lib/types';
import styles from './Summary.module.css';

interface SourceCardProps {
  sourceName: string | null;
  environmentLabel: string;
  stats: StatsRow | null;
  /** Events and patterns inside the selected window, as opposed to all-time stats. */
  digest: Digest | null;
  /** How many patterns are new or spiking against the previous window. */
  growing: number | null;
  lastFetch: FetchRunRow | null;
}

export function SourceCard({ sourceName, environmentLabel, stats, digest, growing, lastFetch }: SourceCardProps) {
  return (
    <Panel>
      <PanelHeader>
        <Overline>{copy.source.title}</Overline>
        <span className={styles.sourceLine}>
          <span className={styles.live} aria-hidden="true" />
          {copy.source.connected}
        </span>
      </PanelHeader>

      <div className={styles.figures}>
        <div className={styles.figure}>
          <span className={styles.big}>{count(digest?.totals.logs ?? 0)}</span>
          <span className={styles.figureLabel}>{copy.source.events}</span>
        </div>
        <div className={styles.figure}>
          <span className={styles.big}>{count(digest?.totals.clusters ?? 0)}</span>
          <span className={styles.figureLabel}>{copy.source.patterns}</span>
        </div>
        {growing !== null && (
          <div className={styles.figure}>
            <span className={styles.big}>{count(growing)}</span>
            <span className={styles.figureLabel}>in crescita</span>
          </div>
        )}
      </div>

      <span className={styles.sourceLine}>
        {sourceName ?? '—'} · {environmentLabel}
      </span>
      <p className={styles.note}>{copy.source.readOnly}</p>
      <p className={styles.note}>
        {copy.source.lastFetch}: {lastFetch ? age(lastFetch.ran_at) : copy.source.never}
        {lastFetch?.api_version ? ` · ${copy.source.apiVersion} ${lastFetch.api_version}` : ''}
        {stats
          ? ` · catalogo: ${count(stats.clusters)} ${copy.source.patterns} / ${count(stats.logs)} ${copy.source.events}`
          : ''}
      </p>
    </Panel>
  );
}

/**
 * Volume per severity over the selected window. Not a timeline: the API exposes totals
 * per level, not per time bucket, and drawing a curve from data that does not exist
 * would be a decorative lie. A real timeline needs a histogram endpoint.
 */
export function SeverityVolume({ digest }: { digest: Digest | null }) {
  const bySeverity = digest?.totals.bySeverity ?? {};
  const total = digest?.totals.logs ?? 0;
  const rows = SEVERITIES.map((s) => ({ severity: s, value: bySeverity[s] ?? bySeverity[s.toLowerCase()] ?? 0 }));
  const max = Math.max(1, ...rows.map((r) => r.value));

  return (
    <Panel>
      <PanelHeader>
        <Overline>volume per severity</Overline>
        <Overline>{count(total)} eventi</Overline>
      </PanelHeader>

      <div className={styles.bars}>
        {rows.map((r) => (
          <div key={r.severity} className={styles.bar}>
            <span className={styles.barLabel}>{r.severity.toLowerCase()}</span>
            <span className={styles.track}>
              <span
                className={styles.fill}
                style={{ width: `${(r.value / max) * 100}%`, '--sev': severityColor(r.severity) } as CSSProperties}
              />
            </span>
            <span className={styles.barValue}>
              {count(r.value)}
              <span className={styles.barShare}>{share(r.value, total)}</span>
            </span>
          </div>
        ))}
      </div>
      <p className={styles.gap}>
        distribuzione sull’intervallo selezionato · andamento nel tempo: serve un endpoint histogram
      </p>
    </Panel>
  );
}

export function SummaryLayout({ children }: { children: ReactNode }) {
  return <div className={styles.layout}>{children}</div>;
}
