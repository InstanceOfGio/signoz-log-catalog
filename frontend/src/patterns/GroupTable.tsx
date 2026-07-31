import { Fragment } from 'react';
import { SeverityLabel, Tag } from '../components/Severity';
import { Template } from '../components/Template';
import { copy } from '../lib/copy';
import { age, count } from '../lib/format';
import type { GroupViewProps } from './group';
import styles from './GroupTable.module.css';

/**
 * Variant C: the same patterns as a table. Used when the question is ranking — which
 * five patterns account for the volume — rather than what any single one says.
 */
export function GroupTable({ clusters, expanded, onToggle, showEnvironment, renderDetail }: GroupViewProps) {
  return (
    <div className={styles.wrap}>
      <table className={styles.table}>
        <thead>
          <tr>
            <th>{copy.group.level}</th>
            <th>{copy.group.pattern}</th>
            <th>{copy.group.service}</th>
            <th className={styles.numeric}>{copy.group.occurrences}</th>
            <th className={styles.numeric}>{copy.group.lastSeen}</th>
          </tr>
        </thead>
        <tbody>
          {clusters.map((c) => {
            const open = expanded.has(c.id);
            return (
              <Fragment key={c.id}>
                <tr className={styles.rowButton} onClick={() => onToggle(c.id)} aria-expanded={open}>
                  <td className={styles.level}>
                    <SeverityLabel severity={c.severity} />
                  </td>
                  <td className={styles.pattern}>
                    {showEnvironment && <Tag>{c.environment}</Tag>} <Template template={c.template} clamp />
                  </td>
                  <td className={styles.service}>{c.service || '—'}</td>
                  <td className={styles.count}>{count(c.inRange)}</td>
                  <td className={styles.last}>{age(c.lastInRange)}</td>
                </tr>
                {open && (
                  <tr>
                    <td className={styles.detailCell} colSpan={5}>
                      {renderDetail(c)}
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
