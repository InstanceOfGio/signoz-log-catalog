import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import config from './config';
import { hashApiKey } from './auth';
import type {
  ApiKeyRow,
  ApiKeyStore,
  RevokeResult,
  DigestQuery,
  DigestRaw,
  DigestTopRow,
  TrendCountRow,
  ClusterCacheRow,
  FingerprintRow,
  LogInsertRow,
  ClusterRow,
  FetchRunRow,
  StatsRow,
  ClusterInRangeRow,
  SampleRow,
  ClusterDetail,
  ClusterLatest,
  ClustersInRangeQuery,
} from '../types';

const dbFile = path.resolve(config.dbPath);
fs.mkdirSync(path.dirname(dbFile), { recursive: true });

const db = new Database(dbFile);
db.pragma('journal_mode = WAL');
db.pragma('synchronous = NORMAL');

db.exec(`
CREATE TABLE IF NOT EXISTS clusters (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  fingerprint TEXT NOT NULL UNIQUE,      -- sha1(environment|severity|service|template)
  template    TEXT NOT NULL,
  environment TEXT NOT NULL DEFAULT 'default',  -- which installation these logs came from
  severity    TEXT NOT NULL DEFAULT '',
  service     TEXT NOT NULL DEFAULT '',
  count       INTEGER NOT NULL DEFAULT 0,
  first_seen  INTEGER,
  last_seen   INTEGER,
  created_at  INTEGER NOT NULL
);

-- aliases: several fingerprints can point to the same cluster (fuzzy merge)
CREATE TABLE IF NOT EXISTS cluster_fingerprints (
  fingerprint TEXT PRIMARY KEY,
  cluster_id  INTEGER NOT NULL REFERENCES clusters(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS logs (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  signoz_id  TEXT UNIQUE,                -- the source's native id (legacy column name); dedup on re-fetch
  cluster_id INTEGER NOT NULL REFERENCES clusters(id) ON DELETE CASCADE,
  ts         INTEGER NOT NULL,           -- epoch ms
  environment TEXT NOT NULL DEFAULT 'default',
  severity   TEXT NOT NULL DEFAULT '',
  service    TEXT NOT NULL DEFAULT '',
  body       TEXT NOT NULL DEFAULT '',
  attributes TEXT,                       -- JSON string
  source     TEXT NOT NULL DEFAULT 'signoz'  -- provenance: which LogSource ingested this row
);
CREATE INDEX IF NOT EXISTS idx_logs_cluster_ts ON logs(cluster_id, ts);
CREATE INDEX IF NOT EXISTS idx_logs_ts ON logs(ts);

CREATE TABLE IF NOT EXISTS fetch_runs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  ran_at      INTEGER NOT NULL,
  range_start INTEGER NOT NULL,
  range_end   INTEGER NOT NULL,
  filter_expr TEXT,
  fetched     INTEGER NOT NULL DEFAULT 0,
  inserted    INTEGER NOT NULL DEFAULT 0,
  duplicates  INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  api_version TEXT
);

-- Issued API keys. Only the SHA-256 digest is stored, so a leaked catalog does not leak
-- usable keys; revocation is a timestamp, keeping the audit trail of what once existed.
CREATE TABLE IF NOT EXISTS api_keys (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  name         TEXT NOT NULL,
  prefix       TEXT NOT NULL,            -- leading chars of the key, for display only
  hash         TEXT NOT NULL UNIQUE,     -- sha256(key); the key itself is never stored
  created_at   INTEGER NOT NULL,
  last_used_at INTEGER,
  revoked_at   INTEGER
);
`);

// Migrations for catalogs created before later features. Additive ADD COLUMN with a
// constant default is safe and does not rewrite the table, so it won't disrupt another
// process that already has the DB open.
const columns = (table: string): string[] =>
  (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name);

if (!columns('logs').includes('source')) {
  db.exec("ALTER TABLE logs ADD COLUMN source TEXT NOT NULL DEFAULT 'signoz'");
}
// Multi-environment: existing rows all came from the one configured SigNoz, which is the
// environment the single-environment shorthand is now called. Their fingerprints were
// hashed without a namespace, which is exactly what `default` maps to (see
// LEGACY_ENVIRONMENT in clustering.ts), so nothing needs re-clustering.
for (const table of ['clusters', 'logs']) {
  if (!columns(table).includes('environment')) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN environment TEXT NOT NULL DEFAULT 'default'`);
  }
}
db.exec('CREATE INDEX IF NOT EXISTS idx_logs_env_ts ON logs(environment, ts)');

const stmt = {
  allClustersForCache: db.prepare('SELECT id, template, environment, severity, service FROM clusters'),
  allFingerprints: db.prepare('SELECT fingerprint, cluster_id FROM cluster_fingerprints'),
  insertCluster: db.prepare(`
    INSERT INTO clusters (fingerprint, template, environment, severity, service, count, first_seen, last_seen, created_at)
    VALUES (@fingerprint, @template, @environment, @severity, @service, 0, @ts, @ts, @now)`),
  addFingerprint: db.prepare('INSERT OR IGNORE INTO cluster_fingerprints (fingerprint, cluster_id) VALUES (?, ?)'),
  updateTemplate: db.prepare('UPDATE clusters SET template = ? WHERE id = ?'),
  insertLog: db.prepare(`
    INSERT OR IGNORE INTO logs (signoz_id, cluster_id, ts, environment, severity, service, body, attributes, source)
    VALUES (@signoz_id, @cluster_id, @ts, @environment, @severity, @service, @body, @attributes, @source)`),
  bumpCluster: db.prepare(`
    UPDATE clusters SET
      count = count + 1,
      first_seen = MIN(COALESCE(first_seen, @ts), @ts),
      last_seen  = MAX(COALESCE(last_seen, @ts), @ts)
    WHERE id = @id`),
  insertFetchRun: db.prepare(`
    INSERT INTO fetch_runs (ran_at, range_start, range_end, filter_expr, fetched, inserted, duplicates, duration_ms, api_version)
    VALUES (@ran_at, @range_start, @range_end, @filter_expr, @fetched, @inserted, @duplicates, @duration_ms, @api_version)`),
  lastFetchRun: db.prepare('SELECT * FROM fetch_runs ORDER BY id DESC LIMIT 1'),
  clusterById: db.prepare('SELECT * FROM clusters WHERE id = ?'),
  samples: db.prepare(`
    SELECT ts, severity, service, body, attributes, source FROM logs
    WHERE cluster_id = ? AND ts BETWEEN ? AND ?
    ORDER BY ts DESC LIMIT ?`),
  latestLog: db.prepare(`
    SELECT ts, severity, service, body, attributes, source FROM logs
    WHERE cluster_id = ? AND ts BETWEEN ? AND ?
    ORDER BY ts DESC LIMIT 1`),
  deleteCluster: db.prepare('DELETE FROM clusters WHERE id = ?'),
  stats: db.prepare(`
    SELECT (SELECT COUNT(*) FROM clusters) AS clusters,
           (SELECT COUNT(*) FROM logs)     AS logs,
           (SELECT MIN(ts) FROM logs)      AS oldest,
           (SELECT MAX(ts) FROM logs)      AS newest`),
  metaSeverities: db.prepare('SELECT DISTINCT severity FROM clusters ORDER BY severity'),
  metaServices: db.prepare('SELECT DISTINCT service FROM clusters ORDER BY service'),
  metaEnvironments: db.prepare('SELECT DISTINCT environment FROM clusters ORDER BY environment'),
  insertApiKey: db.prepare(`
    INSERT INTO api_keys (name, prefix, hash, created_at) VALUES (@name, @prefix, @hash, @created_at)`),
  activeApiKeyByHash: db.prepare('SELECT * FROM api_keys WHERE hash = ? AND revoked_at IS NULL'),
  touchApiKey: db.prepare('UPDATE api_keys SET last_used_at = ? WHERE id = ?'),
  anyActiveApiKey: db.prepare('SELECT 1 FROM api_keys WHERE revoked_at IS NULL LIMIT 1'),
  listApiKeys: db.prepare('SELECT * FROM api_keys ORDER BY id'),
  apiKeyById: db.prepare('SELECT * FROM api_keys WHERE id = ?'),
  apiKeyByPrefix: db.prepare('SELECT * FROM api_keys WHERE prefix = ?'),
  apiKeyByHash: db.prepare('SELECT * FROM api_keys WHERE hash = ?'),
  clusterIdByFingerprintPrefix: db.prepare(
    'SELECT cluster_id FROM cluster_fingerprints WHERE fingerprint LIKE ? ORDER BY fingerprint LIMIT 1',
  ),
  revokeApiKey: db.prepare('UPDATE api_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL'),
};

interface InsertClusterArgs {
  fingerprint: string;
  template: string;
  environment: string;
  severity: string;
  service: string;
  ts: number;
}

/**
 * Optional scope filters appended to an aggregate's WHERE. Named parameters are always
 * bound (SQLite rejects unused *named* parameters only if absent, not if unreferenced),
 * so one prepared SQL string covers filtered and unfiltered calls alike.
 */
const scopeClause = (environment?: string | null, service?: string | null): string =>
  [environment ? 'AND c.environment = @environment' : '', service ? 'AND c.service = @service' : '']
    .filter(Boolean)
    .join(' ');

/** Resolve a key reference as the CLI accepts it: numeric id, display prefix, or the key itself. */
function findApiKeyByRef(ref: string): ApiKeyRow | undefined {
  const trimmed = ref.trim();
  if (/^\d+$/.test(trimmed)) return stmt.apiKeyById.get(Number(trimmed)) as ApiKeyRow | undefined;
  const byPrefix = stmt.apiKeyByPrefix.get(trimmed) as ApiKeyRow | undefined;
  return byPrefix ?? (stmt.apiKeyByHash.get(hashApiKey(trimmed)) as ApiKeyRow | undefined);
}

const api = {
  raw: db,

  allClustersForCache: (): ClusterCacheRow[] => stmt.allClustersForCache.all() as ClusterCacheRow[],
  allFingerprints: (): FingerprintRow[] => stmt.allFingerprints.all() as FingerprintRow[],

  insertCluster({ fingerprint, template, environment, severity, service, ts }: InsertClusterArgs): number {
    const info = stmt.insertCluster.run({
      fingerprint,
      template,
      environment,
      severity,
      service,
      ts,
      now: Date.now(),
    });
    const id = Number(info.lastInsertRowid);
    stmt.addFingerprint.run(fingerprint, id);
    return id;
  },

  addFingerprint: (fp: string, clusterId: number) => stmt.addFingerprint.run(fp, clusterId),
  updateClusterTemplate: (id: number, template: string) => stmt.updateTemplate.run(template, id),

  /** Insert a log; returns true if new, false if duplicate. */
  insertLog(row: LogInsertRow): boolean {
    const info = stmt.insertLog.run(row);
    if (info.changes === 0) return false;
    stmt.bumpCluster.run({ id: row.cluster_id, ts: row.ts });
    return true;
  },

  transaction: <A extends unknown[]>(fn: (...args: A) => void) => db.transaction(fn),

  insertFetchRun: (row: FetchRunRow) => stmt.insertFetchRun.run(row),
  lastFetchRun: (): FetchRunRow | undefined => stmt.lastFetchRun.get() as FetchRunRow | undefined,

  /** Clusters aggregated over an interval, with optional filters. */
  clustersInRange({
    start,
    end,
    environment,
    severity,
    service,
    q,
    sort = 'count',
    limit = 500,
  }: ClustersInRangeQuery): ClusterInRangeRow[] {
    const where = ['l.ts BETWEEN @start AND @end'];
    const params: Record<string, string | number> = { start, end, limit };
    if (environment) {
      where.push('c.environment = @environment');
      params.environment = environment;
    }
    if (severity) {
      where.push('c.severity = @severity');
      params.severity = severity;
    }
    if (service) {
      where.push('c.service = @service');
      params.service = service;
    }
    if (q) {
      where.push('LOWER(c.template) LIKE @q');
      params.q = `%${q.toLowerCase()}%`;
    }
    const order = sort === 'recent' ? 'lastInRange DESC' : 'inRange DESC, lastInRange DESC';
    return db
      .prepare(
        `
        SELECT c.id, c.fingerprint, c.template, c.environment, c.severity, c.service, c.count AS total,
               COUNT(l.id) AS inRange,
               MIN(l.ts) AS firstInRange, MAX(l.ts) AS lastInRange,
               (SELECT json_extract(l2.attributes, '$.trace_id')
                  FROM logs l2
                 WHERE l2.cluster_id = c.id AND l2.ts BETWEEN @start AND @end
                   AND json_extract(l2.attributes, '$.trace_id') IS NOT NULL
                 ORDER BY l2.ts DESC LIMIT 1) AS lastTraceId
        FROM clusters c
        JOIN logs l ON l.cluster_id = c.id
        WHERE ${where.join(' AND ')}
        GROUP BY c.id
        ORDER BY ${order}
        LIMIT @limit`,
      )
      .all(params) as ClusterInRangeRow[];
  },

  clusterDetail(id: number, start: number, end: number, limit = 20): ClusterDetail | null {
    const cluster = stmt.clusterById.get(id) as ClusterRow | undefined;
    if (!cluster) return null;
    const samples = (
      stmt.samples.all(id, start, end, limit) as Array<Omit<SampleRow, 'attributes'> & { attributes: string | null }>
    ).map((s): SampleRow => ({
      ...s,
      attributes: s.attributes ? JSON.parse(s.attributes) : null,
    }));
    return { cluster, samples };
  },

  /** The single most recent log of a cluster within [start, end]. */
  clusterLatest(id: number, start: number, end: number): ClusterLatest | null {
    const cluster = stmt.clusterById.get(id) as ClusterRow | undefined;
    if (!cluster) return null;
    const row = stmt.latestLog.get(id, start, end) as
      (Omit<SampleRow, 'attributes'> & { attributes: string | null }) | undefined;
    const latest: SampleRow | null = row
      ? { ...row, attributes: row.attributes ? JSON.parse(row.attributes) : null }
      : null;
    return { cluster, latest };
  },

  /**
   * Resolve a cluster reference the way the agent-facing endpoints accept it: a numeric
   * id, or a fingerprint (full sha1 or a prefix of at least 8 chars — enough to be
   * unambiguous in a catalog of this size, and short enough to quote in a report).
   * Fingerprints survive across catalogs; row ids do not.
   */
  resolveClusterRef(ref: string): number | null {
    const trimmed = ref.trim();
    if (/^\d+$/.test(trimmed)) return Number(trimmed);
    if (!/^[0-9a-f]{8,40}$/i.test(trimmed)) return null;
    const row = stmt.clusterIdByFingerprintPrefix.get(`${trimmed.toLowerCase()}%`) as
      { cluster_id: number } | undefined;
    return row ? row.cluster_id : null;
  },

  /**
   * Everything the digest is computed from, in four aggregate queries instead of the
   * clusters-then-N-details round trips a caller would otherwise make.
   */
  digest({ start, end, environment = null, service = null, top = 10, maxBody = 200 }: DigestQuery): DigestRaw {
    const params = { start, end, environment, service, limit: top, maxBody };
    const scope = scopeClause(environment, service);
    const totals = db
      .prepare(
        `SELECT COUNT(l.id) AS logs, COUNT(DISTINCT l.cluster_id) AS clusters
           FROM logs l JOIN clusters c ON c.id = l.cluster_id
          WHERE l.ts BETWEEN @start AND @end ${scope}`,
      )
      .get(params) as { logs: number; clusters: number };

    const bySeverity = db
      .prepare(
        `SELECT l.severity AS severity, COUNT(*) AS logs
           FROM logs l JOIN clusters c ON c.id = l.cluster_id
          WHERE l.ts BETWEEN @start AND @end ${scope}
          GROUP BY l.severity ORDER BY logs DESC`,
      )
      .all(params) as Array<{ severity: string; logs: number }>;

    const services = db
      .prepare(
        `SELECT l.service AS service, COUNT(*) AS logs, COUNT(DISTINCT l.cluster_id) AS clusters
           FROM logs l JOIN clusters c ON c.id = l.cluster_id
          WHERE l.ts BETWEEN @start AND @end ${scope}
          GROUP BY l.service ORDER BY logs DESC`,
      )
      .all(params) as Array<{ service: string; logs: number; clusters: number }>;

    // The sample body is truncated in SQL: a full 20k-char body would dwarf the digest.
    const topRows = db
      .prepare(
        `SELECT c.id, c.fingerprint, c.template, c.environment, c.severity, c.service, c.count AS total,
                COUNT(l.id) AS inRange, MIN(l.ts) AS firstInRange, MAX(l.ts) AS lastInRange,
                (SELECT substr(l2.body, 1, @maxBody) FROM logs l2
                  WHERE l2.cluster_id = c.id AND l2.ts BETWEEN @start AND @end
                  ORDER BY l2.ts DESC LIMIT 1) AS sample,
                (SELECT json_extract(l2.attributes, '$.trace_id') FROM logs l2
                  WHERE l2.cluster_id = c.id AND l2.ts BETWEEN @start AND @end
                    AND json_extract(l2.attributes, '$.trace_id') IS NOT NULL
                  ORDER BY l2.ts DESC LIMIT 1) AS lastTraceId
           FROM clusters c JOIN logs l ON l.cluster_id = c.id
          WHERE l.ts BETWEEN @start AND @end ${scope}
          GROUP BY c.id
          ORDER BY inRange DESC, lastInRange DESC
          LIMIT @limit`,
      )
      .all(params) as DigestTopRow[];

    return { logs: totals.logs, clusters: totals.clusters, bySeverity, services, top: topRows };
  },

  /**
   * Per-cluster counts for two adjacent windows in one pass, which is what makes
   * new/spiking/resolved computable without holding both result sets in memory.
   * Classification itself lives in `insights.ts` — it is pure and belongs in tests.
   */
  trendCounts(
    current: { start: number; end: number },
    baseline: { start: number; end: number },
    scope: { environment?: string | null; service?: string | null } = {},
  ): TrendCountRow[] {
    const environment = scope.environment ?? null;
    const service = scope.service ?? null;
    return db
      .prepare(
        `SELECT c.id, c.fingerprint, c.template, c.environment, c.severity, c.service,
                SUM(CASE WHEN l.ts BETWEEN @cs AND @ce THEN 1 ELSE 0 END) AS current,
                SUM(CASE WHEN l.ts BETWEEN @bs AND @be THEN 1 ELSE 0 END) AS baseline
           FROM clusters c JOIN logs l ON l.cluster_id = c.id
          WHERE l.ts BETWEEN @bs AND @ce ${scopeClause(environment, service)}
          GROUP BY c.id
         HAVING current > 0 OR baseline > 0`,
      )
      .all({
        cs: current.start,
        ce: current.end,
        bs: baseline.start,
        be: baseline.end,
        environment,
        service,
      }) as TrendCountRow[];
  },

  // --- API keys ---

  createApiKey({ name, prefix, hash }: { name: string; prefix: string; hash: string }): ApiKeyRow {
    const info = stmt.insertApiKey.run({ name, prefix, hash, created_at: Date.now() });
    return stmt.apiKeyById.get(Number(info.lastInsertRowid)) as ApiKeyRow;
  },

  listApiKeys: (): ApiKeyRow[] => stmt.listApiKeys.all() as ApiKeyRow[],

  /** Revoke a key referenced by id, display prefix, or the key itself. */
  revokeApiKey(ref: string): RevokeResult {
    const row = findApiKeyByRef(ref);
    if (!row) return { status: 'not-found' };
    const info = stmt.revokeApiKey.run(Date.now(), row.id);
    const updated = stmt.apiKeyById.get(row.id) as ApiKeyRow;
    return { status: info.changes ? 'revoked' : 'already-revoked', row: updated };
  },

  /** The store the auth middleware reads on every request (so revocation is immediate). */
  apiKeys: {
    findByHash: (hash: string) => stmt.activeApiKeyByHash.get(hash) as ApiKeyRow | undefined,
    touch: (id: number, ts: number) => {
      stmt.touchApiKey.run(ts, id);
    },
    hasActive: () => stmt.anyActiveApiKey.get() !== undefined,
  } satisfies ApiKeyStore,

  deleteCluster: (id: number) => stmt.deleteCluster.run(id),
  stats: (): StatsRow => stmt.stats.get() as StatsRow,
  /** What the catalog actually holds — not what is configured. The UI unions the two. */
  meta: (): { severities: string[]; services: string[]; environments: string[] } => ({
    severities: (stmt.metaSeverities.all() as Array<{ severity: string }>).map((r) => r.severity),
    services: (stmt.metaServices.all() as Array<{ service: string }>).map((r) => r.service),
    environments: (stmt.metaEnvironments.all() as Array<{ environment: string }>).map((r) => r.environment),
  }),
};

export default api;
