import { ChevronDown, ChevronRight } from 'lucide-react';
import { SeverityLabel, SeverityRail, Tag } from '../components/Severity';
import { Template } from '../components/Template';
import { copy } from '../lib/copy';
import { age, count } from '../lib/format';
import type { GroupViewProps } from './group';
import styles from './GroupRows.module.css';

/**
 * Variant A: one collapsible row per pattern, count on the left, expansion in place.
 * This is the on-call view — scan down the counts, open the one that matters.
 */
export function GroupRows({ clusters, expanded, onToggle, showEnvironment, renderDetail }: GroupViewProps) {
  return (
    <div className={styles.list}>
      {clusters.map((c) => {
        const open = expanded.has(c.id);
        return (
          <div key={c.id} className={styles.row} data-expanded={open}>
            <button
              type="button"
              className={styles.head}
              aria-expanded={open}
              aria-label={open ? copy.group.collapse : copy.group.expand}
              onClick={() => onToggle(c.id)}
            >
              <SeverityRail severity={c.severity} />
              <span className={styles.caret}>
                {open ? (
                  <ChevronDown size={16} strokeWidth={1.5} aria-hidden="true" />
                ) : (
                  <ChevronRight size={16} strokeWidth={1.5} aria-hidden="true" />
                )}
              </span>
              <span className={styles.count}>{count(c.inRange)}</span>
              <span className={styles.level}>
                <SeverityLabel severity={c.severity} />
              </span>
              <span className={styles.pattern}>
                {showEnvironment && <Tag>{c.environment}</Tag>}
                <Template template={c.template} clamp />
              </span>
              <span className={styles.meta}>
                <span className={styles.metaLine}>
                  {copy.group.lastSeen} {age(c.lastInRange)}
                </span>
                <span className={styles.metaLine}>
                  {c.service || '—'} · {copy.group.total} {count(c.total)}
                </span>
              </span>
            </button>
            {open && renderDetail(c)}
          </div>
        );
      })}
    </div>
  );
}
