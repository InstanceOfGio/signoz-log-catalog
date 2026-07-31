import type { ReactNode } from 'react';
import styles from './Panel.module.css';

export function Panel({
  children,
  padded = true,
  className,
}: {
  children: ReactNode;
  padded?: boolean;
  className?: string;
}) {
  return (
    <section className={[styles.panel, padded ? styles.padded : '', className].filter(Boolean).join(' ')}>
      {children}
    </section>
  );
}

export function PanelHeader({ children }: { children: ReactNode }) {
  return <div className={styles.header}>{children}</div>;
}

/** The 11px tracked-out mono label that names a column or a block. */
export function Overline({ children }: { children: ReactNode }) {
  return <span className={styles.overline}>{children}</span>;
}

export function SectionTitle({ number, children }: { number?: string; children: ReactNode }) {
  return (
    <h2 className={styles.sectionTitle}>
      {number && <span className={styles.sectionNumber}>{number}</span>}
      {children}
    </h2>
  );
}

export function Prose({ children }: { children: ReactNode }) {
  return <p className={styles.prose}>{children}</p>;
}
