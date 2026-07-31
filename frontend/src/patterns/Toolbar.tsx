import { SearchInput, Select } from '../components/Field';
import { SegmentedControl } from '../components/SegmentedControl';
import { copy } from '../lib/copy';
import { count } from '../lib/format';
import { SEVERITIES } from '../lib/severity';
import type { GroupView } from '../lib/types';
import styles from './Toolbar.module.css';

interface ToolbarProps {
  clusters: number;
  occurrences: number;
  query: string;
  onQuery: (value: string) => void;
  severity: string;
  onSeverity: (value: string) => void;
  sort: 'count' | 'recent';
  onSort: (value: 'count' | 'recent') => void;
  view: GroupView;
  onView: (value: GroupView) => void;
}

/**
 * View-level controls: they filter and re-present what is already in the catalog, and
 * never trigger a fetch from the source. That split is why they live apart from Controls.
 */
export function Toolbar({
  clusters,
  occurrences,
  query,
  onQuery,
  severity,
  onSeverity,
  sort,
  onSort,
  view,
  onView,
}: ToolbarProps) {
  return (
    <div className={styles.toolbar}>
      <span className={styles.summary}>{copy.toolbar.summary(count(clusters), count(occurrences))}</span>

      <span className={styles.severity}>
        <Select
          aria-label={copy.toolbar.severityLabel}
          value={severity}
          placeholder={copy.toolbar.severityAll}
          onChange={(e) => onSeverity(e.target.value)}
          options={SEVERITIES.map((s) => ({ value: s, label: s.toLowerCase() }))}
        />
      </span>

      <span className={styles.search}>
        <SearchInput
          aria-label={copy.toolbar.searchLabel}
          placeholder={copy.toolbar.search}
          value={query}
          onChange={(e) => onQuery(e.target.value)}
        />
      </span>

      <SegmentedControl
        label={copy.toolbar.sort.label}
        value={sort}
        onChange={onSort}
        options={[
          { value: 'count', label: copy.toolbar.sort.count },
          { value: 'recent', label: copy.toolbar.sort.recent },
        ]}
      />

      <SegmentedControl
        label={copy.toolbar.view.label}
        value={view}
        onChange={onView}
        options={[
          { value: 'rows', label: copy.toolbar.view.rows },
          { value: 'cards', label: copy.toolbar.view.cards },
          { value: 'table', label: copy.toolbar.view.table },
        ]}
      />
    </div>
  );
}
