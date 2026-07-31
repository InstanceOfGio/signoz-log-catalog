import type { ButtonHTMLAttributes, ReactNode } from 'react';
import styles from './Button.module.css';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';
type Size = 'sm' | 'md';

interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  variant?: Variant;
  size?: Size;
  /** Shows a spinner and blocks the click, without collapsing the button's width. */
  busy?: boolean;
  icon?: ReactNode;
  children: ReactNode;
}

export function Button({ variant = 'secondary', size = 'md', busy = false, icon, children, ...rest }: ButtonProps) {
  return (
    <button
      type="button"
      {...rest}
      disabled={rest.disabled || busy}
      data-busy={busy}
      aria-busy={busy || undefined}
      className={[styles.button, styles[variant], styles[size], rest.className].filter(Boolean).join(' ')}
    >
      {busy ? <span className={styles.spinner} aria-hidden="true" /> : icon}
      {children}
    </button>
  );
}
