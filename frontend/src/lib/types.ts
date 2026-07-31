/**
 * API contract, expressed by reusing the backend's own types instead of restating them.
 * The import is type-only, so nothing from the server ends up in the bundle — but a
 * field renamed in src/types.ts breaks this build, which is the point.
 */
import type {
  ClusterDetail,
  ClusterInRangeRow,
  ClusterRow,
  Digest,
  FetchRunRow,
  FetchSummary,
  PublicEnvironment,
  SampleRow,
  StatsRow,
  TrendItem,
  Trends,
} from '../../../src/types';

export type {
  ClusterDetail,
  ClusterInRangeRow,
  ClusterRow,
  Digest,
  FetchRunRow,
  FetchSummary,
  PublicEnvironment,
  SampleRow,
  StatsRow,
  TrendItem,
  Trends,
};

/** GET /api/meta — what the catalog holds plus what this instance can currently reach. */
export interface Meta {
  severities: string[];
  services: string[];
  environments: string[];
  configured: PublicEnvironment[];
  stats: StatsRow;
  lastFetch: FetchRunRow | null;
  source: { id: string; name: string; canListServices: boolean } | null;
  defaults: {
    environment: string | null;
    traceUrlTemplates: Record<string, string>;
  };
}

/** GET /api/discover — service names for the picker. `warning` means degraded, not failed. */
export interface Discovery {
  environment: string;
  services: string[];
  warning?: string;
}

/** GET /api/clusters */
export interface ClustersResponse {
  start: number;
  end: number;
  clusters: ClusterInRangeRow[];
}

/** POST /api/fetch */
export type FetchResponse = FetchSummary & { environment: string };

export interface FetchRequest {
  environment?: string;
  start: number;
  end: number;
  services?: string[];
  excludeSeverities?: string[];
  extraFilter?: string;
  maxLogs?: number;
}

export interface ClustersQuery {
  start: number;
  end: number;
  environment?: string;
  severity?: string;
  service?: string;
  q?: string;
  sort?: 'count' | 'recent';
  limit?: number;
}

/** How the aggregated group is presented. Three treatments of the same data. */
export type GroupView = 'rows' | 'cards' | 'table';

export type Theme = 'dark' | 'light';
export type Density = 'comfortable' | 'compact';

/** Outcome of the last source fetch, as the controls panel reports it. */
export interface FetchStatus {
  kind: 'ok' | 'error';
  message: string;
  /** The expression actually sent to the source, when it returned one. */
  query?: string;
}
