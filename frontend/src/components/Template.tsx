import { splitTemplate } from '../lib/format';
import styles from './Template.module.css';

/**
 * Renders a clustered template with its masked spans as chips. This is the tool's
 * signature: you can see exactly what got normalised away, so ‹host› is visibly a
 * variable and not part of the message.
 */
export function Template({ template, clamp = false }: { template: string; clamp?: boolean }) {
  const parts = splitTemplate(template);
  return (
    <span className={[styles.template, clamp ? styles.clamp : ''].filter(Boolean).join(' ')}>
      {parts.map((part, i) =>
        part.kind === 'placeholder' ? (
          <span key={i} className={styles.placeholder}>
            ‹{part.value}›
          </span>
        ) : (
          <span key={i}>{part.value}</span>
        ),
      )}
    </span>
  );
}
