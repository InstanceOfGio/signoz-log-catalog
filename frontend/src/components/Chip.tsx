import { X } from 'lucide-react';
import type { ReactNode } from 'react';
import styles from './Chip.module.css';

interface ChipProps {
  children: ReactNode;
  /** Present = the chip is a toggle and reports its state to assistive tech. */
  pressed?: boolean;
  onClick?: () => void;
  /** Shows an × that removes the chip — a filter you can take back off. */
  onDismiss?: () => void;
  dismissLabel?: string;
  title?: string;
}

export function Chip({ children, pressed, onClick, onDismiss, dismissLabel, title }: ChipProps) {
  const interactive = Boolean(onClick) || pressed !== undefined;
  return (
    <span
      className={[styles.chip, interactive ? '' : styles.static].filter(Boolean).join(' ')}
      role={interactive ? 'button' : undefined}
      tabIndex={interactive ? 0 : undefined}
      aria-pressed={pressed}
      title={title}
      onClick={onClick}
      onKeyDown={(e) => {
        if (!onClick) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onClick();
        }
      }}
    >
      {children}
      {onDismiss && (
        <button
          type="button"
          className={styles.dismiss}
          aria-label={dismissLabel}
          onClick={(e) => {
            e.stopPropagation();
            onDismiss();
          }}
        >
          <X size={12} strokeWidth={1.5} aria-hidden="true" />
        </button>
      )}
    </span>
  );
}
