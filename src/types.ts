// Shared types across the backend. Kept in one place so the SigNoz/DB boundaries
// (where data is external and untrusted) are described once and reused.

/**
 * One target installation: a SigNoz behind its own URL and key, or the offline file
 * source. Environments are the top-level scope of the catalog — clusters, counts and
 * queries are all namespaced by one, so the same error in prod and staging never merges.
 */
export interface Environment {
  id: string;
  label: string;
  baseUrl: string;
  apiKey: string;
  apiVersion: string;
  /** `{base}` already substituted; `{traceId}` still to be filled in. */
  traceUrlTemplate: string;
}

/** What the UI and API may see: never the key. */
export type PublicEnvironment = Pick<Environment, 'id' | 'label' | 'baseUrl'>;

export interface AppConfig {
  environments: Environment[];
  signozBaseUrl: string;
  signozApiKey: string;
  signozApiVersion: string;
  requestTimeoutMs: number;
  signozTraceUrl: string;
  pageSize: number;
  maxLogsPerFetch: number;
  similarityThreshold: number;
  maxBodyChars: number;
  maxStoredBodyChars: number;
  templateMaxTokens: number;
  port: number;
  dbPath: string;
  traceUrlTemplate: string;
  traceUrlFor(traceId: string | null | undefined): string | null;

  // --- Auth (HTTP Basic; empty user+password = disabled) ---
  authUser: string;
  authPassword: string;
  authRealm: string;

  // --- Log source selection ---
  logSource: string; // which adapter is active: 'signoz' | 'file' | …
  logFilePath: string; // JSONL path for the 'file' source
}

// --- Auth ---

export interface BasicCredentials {
  user: string;
  password: string;
}

/** The slice of AppConfig the auth layer needs, so it can be built in tests without one. */
export interface AuthConfig {
  authUser: string;
  authPassword: string;
  authRealm: string;
}

/** A minted API key as stored. Only the digest is kept — never the key itself. */
export interface ApiKeyRow {
  id: number;
  name: string;
  prefix: string; // leading chars of the key, for display in `key list` only
  hash: string;
  created_at: number;
  last_used_at: number | null;
  revoked_at: number | null;
}

/** A freshly generated key. `key` is shown once at creation and is not recoverable. */
export interface GeneratedApiKey {
  key: string;
  prefix: string;
  hash: string;
}

/** Outcome of a revoke attempt: the CLI reports these three cases differently. */
export type RevokeResult = { status: 'revoked' | 'already-revoked'; row: ApiKeyRow } | { status: 'not-found' };

/** The persistence surface the auth layer needs, so middleware is testable without SQLite. */
export interface ApiKeyStore {
  /** An active (non-revoked) key with this digest, if any. */
  findByHash(hash: string): ApiKeyRow | undefined;
  /** Record a successful use. Best-effort bookkeeping, not part of the decision. */
  touch(id: number, ts: number): void;
  /** Whether any active key exists — minting one is what turns the API-key gate on. */
  hasActive(): boolean;
}

/** A log row after normalization, as stored/clustered. Source-agnostic. */
export interface NormalizedLog {
  /** The source's native id (e.g. SigNoz log id), used for dedup. Null if the source has none. */
  sourceId: string | null;
  ts: number;
  severity: string;
  service: string;
  body: string;
  attributes: Record<string, unknown>;
}

// --- SigNoz HTTP ---

export type ApiVersion = 'v5' | 'v4';

/** Raw result of an HTTP call to SigNoz (json is parsed best-effort). */
export interface SignozResponse {
  status: number;
  json: any;
  text: string;
}

export interface FetchLogsParams {
  start: number;
  end: number;
  services?: string[] | null;
  excludeSeverities?: string[] | null;
  extraFilter?: string;
  maxLogs?: number;
  onPage?: (count: number, total: number) => void;
}

export interface FetchLogsResult {
  logs: NormalizedLog[];
  apiVersion: ApiVersion | null;
  truncated: boolean;
  expression: string;
}

// --- Log sources (provider abstraction) ---

/**
 * A pluggable log source. SigNoz is the first adapter; others (files, Loki, …)
 * implement the same shape. Everything downstream works on NormalizedLog, so the
 * catalog / clustering / API never depend on a concrete source.
 *
 * `fetchLogs` is the only required capability. `listServices` and `traceUrlFor`
 * are OPTIONAL: a source that can't provide them simply omits the method and the
 * UI degrades (no service picker / no trace deep-link).
 */
export interface LogSource {
  readonly id: string;
  readonly name: string;
  fetchLogs(params: FetchLogsParams): Promise<FetchLogsResult>;
  listServices?(range: { start: number; end: number }): Promise<string[]>;
  traceUrlFor?(traceId: string | null | undefined): string | null;
}

// --- DB rows ---

export interface ClusterCacheRow {
  id: number;
  template: string;
  environment: string;
  severity: string;
  service: string;
}

export interface FingerprintRow {
  fingerprint: string;
  cluster_id: number;
}

export interface LogInsertRow {
  signoz_id: string;
  cluster_id: number;
  ts: number;
  environment: string;
  severity: string;
  service: string;
  body: string;
  attributes: string;
  source: string;
}

export interface ClusterRow {
  id: number;
  fingerprint: string;
  template: string;
  environment: string;
  severity: string;
  service: string;
  count: number;
  first_seen: number | null;
  last_seen: number | null;
  created_at: number;
}

export interface FetchRunRow {
  ran_at: number;
  range_start: number;
  range_end: number;
  filter_expr: string | null;
  fetched: number;
  inserted: number;
  duplicates: number;
  duration_ms: number;
  api_version: string | null;
}

export interface StatsRow {
  clusters: number;
  logs: number;
  oldest: number | null;
  newest: number | null;
}

export interface ClusterInRangeRow {
  id: number;
  fingerprint: string;
  template: string;
  environment: string;
  severity: string;
  service: string;
  total: number;
  inRange: number;
  firstInRange: number | null;
  lastInRange: number | null;
  lastTraceId: string | null;
}

export interface SampleRow {
  ts: number;
  severity: string;
  service: string;
  body: string;
  attributes: Record<string, unknown> | null;
  source: string;
}

export interface ClusterDetail {
  cluster: ClusterRow;
  samples: SampleRow[];
}

/** The single most recent log of a cluster (null if none in range). */
export interface ClusterLatest {
  cluster: ClusterRow;
  latest: SampleRow | null;
}

export interface ClustersInRangeQuery {
  start: number;
  end: number;
  environment?: string | null;
  severity?: string | null;
  service?: string | null;
  q?: string | null;
  sort?: 'count' | 'recent';
  limit?: number;
}

// --- insights: digest and trends (agent-facing, pre-aggregated) ---

/** An interval, in both machine and human-readable form (LLMs reason on the ISO pair). */
export interface ReportRange {
  start: number;
  end: number;
  from: string;
  to: string;
  hours: number;
}

/** One row of the digest's top-clusters query, straight out of SQL. */
export interface DigestTopRow {
  id: number;
  fingerprint: string;
  template: string;
  environment: string;
  severity: string;
  service: string;
  total: number; // all-time occurrences
  inRange: number;
  firstInRange: number | null;
  lastInRange: number | null;
  sample: string | null;
  lastTraceId: string | null;
}

export interface DigestQuery {
  start: number;
  end: number;
  environment?: string | null;
  service?: string | null;
  top?: number;
  maxBody?: number;
}

/** Everything the digest needs from the DB, before shaping. */
export interface DigestRaw {
  logs: number;
  clusters: number;
  bySeverity: Array<{ severity: string; logs: number }>;
  services: Array<{ service: string; logs: number; clusters: number }>;
  top: DigestTopRow[];
}

export interface DigestCluster {
  id: number;
  fingerprint: string;
  environment: string;
  severity: string;
  service: string;
  count: number;
  share: number;
  total: number;
  firstSeen: string | null;
  lastSeen: string | null;
  template: string;
  sample: string | null;
  traceUrl: string | null;
}

export interface Digest {
  range: ReportRange;
  totals: { logs: number; clusters: number; bySeverity: Record<string, number> };
  services: Array<{ service: string; logs: number; clusters: number }>;
  top: DigestCluster[];
  truncated: { clusters: boolean; shown: number; total: number };
}

/** Per-cluster occurrence counts in the current window vs the baseline one. */
export interface TrendCountRow {
  id: number;
  fingerprint: string;
  template: string;
  environment: string;
  severity: string;
  service: string;
  current: number;
  baseline: number;
}

export interface TrendsQuery {
  start: number;
  end: number;
  environment?: string | null;
  service?: string | null;
  top?: number;
  /** How many times bigger than the baseline counts as "spiking". */
  factor?: number;
  /** Absolute extra occurrences required, so 1 → 3 is not called a spike. */
  minDelta?: number;
}

export interface TrendItem {
  id: number;
  fingerprint: string;
  template: string;
  environment: string;
  severity: string;
  service: string;
  count: number;
  baselineCount: number;
  /** current / baseline, only meaningful for spiking entries. */
  factor?: number;
}

export interface Trends {
  current: ReportRange;
  baseline: ReportRange;
  new: TrendItem[];
  spiking: TrendItem[];
  resolved: TrendItem[];
  stable: number;
  truncated: { new: boolean; spiking: boolean; resolved: boolean };
  thresholds: { factor: number; minDelta: number };
}

// --- clustering / ingest ---

/** The fields the clusterer needs from a log. */
export interface LogForClustering {
  /** Which installation the log came from; clusters never span two. */
  environment: string;
  severity: string;
  service: string;
  body: unknown;
  ts: number;
}

export interface FetchSummary {
  fetched: number;
  inserted: number;
  duplicates: number;
  clustersTouched: number;
  apiVersion: ApiVersion | null;
  truncated: boolean;
  expression: string;
  durationMs: number;
}
