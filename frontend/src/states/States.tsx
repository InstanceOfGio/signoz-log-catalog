import { AlertTriangle, Inbox, Zap } from 'lucide-react';
import { useState } from 'react';
import type { ReactNode } from 'react';
import { Button } from '../components/Button';
import { copy } from '../lib/copy';
import { count } from '../lib/format';
import styles from './States.module.css';

/** Inline progress, for a refresh that leaves the previous result on screen. */
export function LoadingLine({ done, total }: { done?: number; total?: number }) {
  const progress =
    done !== undefined && total !== undefined ? ` · ${copy.states.loadingOf(count(done), count(total))}` : '';
  return (
    <p className={styles.loading} role="status">
      <span className={styles.spinner} aria-hidden="true" />
      {copy.states.loading}
      {progress}
    </p>
  );
}

/** First load, when there is nothing to keep: shimmer rows in the shape of the result. */
export function SkeletonRows({ rows = 6 }: { rows?: number }) {
  return (
    <div className={styles.skeletonList} aria-busy="true" aria-label={copy.states.loading}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className={styles.skeletonRow} />
      ))}
    </div>
  );
}

interface EmptyStateProps {
  title: string;
  body: string;
  action?: { label: string; onClick: () => void };
}

export function EmptyState({ title, body, action }: EmptyStateProps) {
  return (
    <div className={`${styles.state} ${styles.centered}`}>
      <h3 className={styles.title}>
        <Inbox size={18} strokeWidth={1.5} aria-hidden="true" />
        {title}
      </h3>
      <p className={styles.body}>{body}</p>
      {action && (
        <Button size="sm" variant="secondary" onClick={action.onClick}>
          {action.label}
        </Button>
      )}
    </div>
  );
}

interface ErrorStateProps {
  /** Which source failed and how — the subtitle carries the operational fact. */
  detail: ReactNode;
  message: string;
  onRetry?: () => void;
}

export function ErrorState({ detail, message, onRetry }: ErrorStateProps) {
  const [open, setOpen] = useState(false);
  return (
    <div className={styles.state} role="alert">
      <h3 className={`${styles.title} ${styles.errorTitle}`}>
        <AlertTriangle size={18} strokeWidth={1.5} aria-hidden="true" />
        {copy.states.errorTitle}
      </h3>
      <span className={styles.detail}>{detail}</span>
      <div className={styles.actions}>
        {onRetry && (
          <Button size="sm" variant="secondary" onClick={onRetry}>
            {copy.states.errorRetry}
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
          {copy.states.errorDetails}
        </Button>
      </div>
      {open && <pre className={styles.pre}>{message}</pre>}
    </div>
  );
}

/** A degraded-but-working condition: the catalog is usable, the data is late. */
export function WarningBanner({ children }: { children: ReactNode }) {
  return (
    <p className={styles.banner} role="status">
      <Zap size={13} strokeWidth={1.5} aria-hidden="true" />
      {children}
    </p>
  );
}
