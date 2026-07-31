import type { ReactNode } from 'react';
import type { ClusterInRangeRow } from '../lib/types';

/**
 * The three group variants render the same data three ways, so they take the same props.
 * `renderDetail` is a render prop: the variants own the layout, App owns what expanding
 * a group means.
 */
export interface GroupViewProps {
  clusters: ClusterInRangeRow[];
  expanded: ReadonlySet<number>;
  onToggle: (id: number) => void;
  /** Only shown when more than one environment is configured — otherwise it is noise. */
  showEnvironment: boolean;
  /** Occurrences in the previous window, by cluster id, for the trend badge. */
  baseline: ReadonlyMap<number, number>;
  renderDetail: (cluster: ClusterInRangeRow) => ReactNode;
}
