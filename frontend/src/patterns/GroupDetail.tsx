import { ExternalLink } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '../components/Button';
import { SeverityDot } from '../components/Severity';
import { api, ApiError, traceUrl } from '../lib/api';
import { copy } from '../lib/copy';
import { count, logTimestamp } from '../lib/format';
import type { SampleRow } from '../lib/types';
import { LoadingLine } from '../states/States';
import styles from './GroupDetail.module.css';

/** trace_id is an attribute, not a column: it is present only if the source sent one. */
function traceIdOf(sample: SampleRow): string | null {
  const raw = sample.attributes?.trace_id;
  return typeof raw === 'string' && raw ? raw : null;
}

function RawRow({ sample, href }: { sample: SampleRow; href: string | null }) {
  const traceId = traceIdOf(sample);
  const attributes = sample.attributes ?? {};
  const hasAttributes = Object.keys(attributes).length > 0;

  return (
    <div className={styles.raw}>
      <time className={styles.ts} dateTime={new Date(sample.ts).toISOString()}>
        {logTimestamp(sample.ts)}
      </time>
      <span className={styles.dot}>
        <SeverityDot severity={sample.severity} />
      </span>
      <span className={styles.service} title={sample.service}>
        {sample.service || '—'}
      </span>
      <pre className={styles.message}>{sample.body}</pre>
      {href && traceId ? (
        <a className={styles.traceId} href={href} target="_blank" rel="noopener noreferrer">
          {traceId.slice(0, 6)} <ExternalLink size={11} strokeWidth={1.5} aria-hidden="true" />
        </a>
      ) : (
        <span className={styles.traceId}>{traceId ? traceId.slice(0, 6) : ''}</span>
      )}
      {hasAttributes && (
        <details className={styles.attributes}>
          <summary>{copy.group.attributes}</summary>
          <pre className={styles.attributesBody}>{JSON.stringify(attributes, null, 2)}</pre>
        </details>
      )}
    </div>
  );
}

interface GroupDetailProps {
  clusterId: number;
  environment: string | null;
  start: number;
  end: number;
  traceTemplates: Record<string, string>;
  onDeleted: () => void;
}

/**
 * One state object tagged with the request it answers, so a stale result is detectable
 * without clearing state from inside the effect.
 */
interface DetailState {
  key: string;
  samples: SampleRow[] | null;
  error: string | null;
}

/**
 * Loaded on expand, not with the list: the catalog can hold hundreds of patterns and
 * their samples are only worth a round trip once someone actually opens one.
 */
export function GroupDetail({ clusterId, environment, start, end, traceTemplates, onDeleted }: GroupDetailProps) {
  const [state, setState] = useState<DetailState>({ key: '', samples: null, error: null });
  const [copyState, setCopyState] = useState<'idle' | 'busy' | 'done' | 'failed'>('idle');

  const key = `${clusterId}:${start}:${end}`;

  useEffect(() => {
    let live = true;
    api
      .clusterDetail(clusterId, { start, end, limit: 15 })
      .then((detail) => {
        if (live) setState({ key, samples: detail.samples, error: null });
      })
      .catch((err: unknown) => {
        if (live) setState({ key, samples: null, error: err instanceof ApiError ? err.message : String(err) });
      });
    return () => {
      live = false;
    };
  }, [key, clusterId, start, end]);

  // The window moved or the row changed: what is on screen answers an old question.
  const fresh = state.key === key;
  const samples = fresh ? state.samples : null;
  const error = fresh ? state.error : null;

  async function copyLatest() {
    setCopyState('busy');
    try {
      const latest = await api.clusterLatest(clusterId, { start, end });
      await navigator.clipboard.writeText(JSON.stringify(latest, null, 2));
      setCopyState('done');
    } catch {
      setCopyState('failed');
    }
    setTimeout(() => setCopyState('idle'), 1600);
  }

  async function remove() {
    // Destructive and not undoable: the catalog row and its events both go.
    if (!window.confirm(copy.group.deleteConfirm)) return;
    await api.deleteCluster(clusterId);
    onDeleted();
  }

  const latestWithTrace = samples?.find((s) => traceIdOf(s));
  const latestHref = latestWithTrace ? traceUrl(traceTemplates, environment, traceIdOf(latestWithTrace)) : null;

  return (
    <div className={styles.detail}>
      <div className={styles.head}>
        <span>{samples ? copy.group.samples(count(samples.length)) : copy.states.loading}</span>
        <span className={styles.actions}>
          {latestHref && (
            <a href={latestHref} target="_blank" rel="noopener noreferrer">
              {copy.group.openLatestTrace} <ExternalLink size={11} strokeWidth={1.5} aria-hidden="true" />
            </a>
          )}
          <Button size="sm" variant="ghost" busy={copyState === 'busy'} onClick={copyLatest}>
            {copyState === 'done'
              ? copy.group.copied
              : copyState === 'failed'
                ? copy.group.copyFailed
                : copy.group.copyLatest}
          </Button>
          <Button size="sm" variant="danger" onClick={remove}>
            {copy.group.deleteCluster}
          </Button>
        </span>
      </div>

      {error && <p className={styles.empty}>{error}</p>}
      {!error && !samples && (
        <div className={styles.empty}>
          <LoadingLine />
        </div>
      )}
      {samples && samples.length === 0 && <p className={styles.empty}>{copy.states.emptyBody}</p>}
      {samples && samples.length > 0 && (
        <div className={styles.rows}>
          {samples.map((s, i) => (
            <RawRow key={`${s.ts}-${i}`} sample={s} href={traceUrl(traceTemplates, environment, traceIdOf(s))} />
          ))}
        </div>
      )}
    </div>
  );
}
