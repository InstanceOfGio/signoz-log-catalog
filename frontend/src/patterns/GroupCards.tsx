import { SeverityBadge, Tag, Trend } from '../components/Severity';
import { Template } from '../components/Template';
import { copy } from '../lib/copy';
import { age, count, delta } from '../lib/format';
import type { GroupViewProps } from './group';
import styles from './GroupCards.module.css';

/**
 * Variant B: one card per pattern, with the normalised template as the headline and the
 * count as the figure. Reads as a summary, not as a log — this is the triage view.
 */
export function GroupCards({ clusters, expanded, onToggle, showEnvironment, baseline, renderDetail }: GroupViewProps) {
  return (
    <div className={styles.grid}>
      {clusters.map((c) => {
        const open = expanded.has(c.id);
        const before = baseline.get(c.id);
        return (
          <div key={c.id} className={styles.card} data-expanded={open}>
            <button
              type="button"
              className={styles.body}
              aria-expanded={open}
              aria-label={open ? copy.group.collapse : copy.group.expand}
              onClick={() => onToggle(c.id)}
            >
              <span className={styles.top}>
                <SeverityBadge severity={c.severity} />
                {/* No baseline loaded yet means no claim about the trend, not "stabile". */}
                {before !== undefined && <Trend text={delta(c.inRange, before)} />}
                <span className={styles.count}>{count(c.inRange)}</span>
              </span>

              <span className={styles.pattern}>
                <Template template={c.template} clamp />
              </span>

              <span className={styles.meta}>
                {showEnvironment && <Tag>{c.environment}</Tag>}
                {c.service || '—'} · {copy.group.total} {count(c.total)} · {copy.group.lastSeen} {age(c.lastInRange)}
              </span>
            </button>
            {open && renderDetail(c)}
          </div>
        );
      })}
    </div>
  );
}
