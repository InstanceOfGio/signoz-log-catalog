'use strict';
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const config = require('./config');

const dbFile = path.resolve(config.dbPath);
fs.mkdirSync(path.dirname(dbFile), { recursive: true });

const db = new Database(dbFile);
db.pragma('journal_mode = WAL');
db.pragma('synchronous = NORMAL');

db.exec(`
CREATE TABLE IF NOT EXISTS clusters (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  fingerprint TEXT NOT NULL UNIQUE,      -- fingerprint "originale" del cluster
  template    TEXT NOT NULL,
  severity    TEXT NOT NULL DEFAULT '',
  service     TEXT NOT NULL DEFAULT '',
  count       INTEGER NOT NULL DEFAULT 0,
  first_seen  INTEGER,
  last_seen   INTEGER,
  created_at  INTEGER NOT NULL
);

-- alias: più fingerprint possono puntare allo stesso cluster (merge fuzzy)
CREATE TABLE IF NOT EXISTS cluster_fingerprints (
  fingerprint TEXT PRIMARY KEY,
  cluster_id  INTEGER NOT NULL REFERENCES clusters(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS logs (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  signoz_id  TEXT UNIQUE,                -- dedup su ri-fetch di intervalli sovrapposti
  cluster_id INTEGER NOT NULL REFERENCES clusters(id) ON DELETE CASCADE,
  ts         INTEGER NOT NULL,           -- epoch ms
  severity   TEXT NOT NULL DEFAULT '',
  service    TEXT NOT NULL DEFAULT '',
  body       TEXT NOT NULL DEFAULT '',
  attributes TEXT                        -- JSON string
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
`);

const stmt = {
  allClustersForCache: db.prepare('SELECT id, template, severity, service FROM clusters'),
  allFingerprints: db.prepare('SELECT fingerprint, cluster_id FROM cluster_fingerprints'),
  insertCluster: db.prepare(`
    INSERT INTO clusters (fingerprint, template, severity, service, count, first_seen, last_seen, created_at)
    VALUES (@fingerprint, @template, @severity, @service, 0, @ts, @ts, @now)`),
  addFingerprint: db.prepare(
    'INSERT OR IGNORE INTO cluster_fingerprints (fingerprint, cluster_id) VALUES (?, ?)'
  ),
  updateTemplate: db.prepare('UPDATE clusters SET template = ? WHERE id = ?'),
  insertLog: db.prepare(`
    INSERT OR IGNORE INTO logs (signoz_id, cluster_id, ts, severity, service, body, attributes)
    VALUES (@signoz_id, @cluster_id, @ts, @severity, @service, @body, @attributes)`),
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
    SELECT ts, severity, service, body, attributes FROM logs
    WHERE cluster_id = ? AND ts BETWEEN ? AND ?
    ORDER BY ts DESC LIMIT ?`),
  deleteCluster: db.prepare('DELETE FROM clusters WHERE id = ?'),
  stats: db.prepare(`
    SELECT (SELECT COUNT(*) FROM clusters) AS clusters,
           (SELECT COUNT(*) FROM logs)     AS logs,
           (SELECT MIN(ts) FROM logs)      AS oldest,
           (SELECT MAX(ts) FROM logs)      AS newest`),
  metaSeverities: db.prepare('SELECT DISTINCT severity FROM clusters ORDER BY severity'),
  metaServices: db.prepare('SELECT DISTINCT service FROM clusters ORDER BY service'),
};

module.exports = {
  raw: db,

  allClustersForCache: () => stmt.allClustersForCache.all(),
  allFingerprints: () => stmt.allFingerprints.all(),

  insertCluster({ fingerprint, template, severity, service, ts }) {
    const info = stmt.insertCluster.run({ fingerprint, template, severity, service, ts, now: Date.now() });
    const id = Number(info.lastInsertRowid);
    stmt.addFingerprint.run(fingerprint, id);
    return id;
  },

  addFingerprint: (fp, clusterId) => stmt.addFingerprint.run(fp, clusterId),
  updateClusterTemplate: (id, template) => stmt.updateTemplate.run(template, id),

  /** Inserisce un log; ritorna true se nuovo, false se duplicato. */
  insertLog(row) {
    const info = stmt.insertLog.run(row);
    if (info.changes === 0) return false;
    stmt.bumpCluster.run({ id: row.cluster_id, ts: row.ts });
    return true;
  },

  transaction: (fn) => db.transaction(fn),

  insertFetchRun: (row) => stmt.insertFetchRun.run(row),
  lastFetchRun: () => stmt.lastFetchRun.get(),

  /** Cluster aggregati in un intervallo, con filtri opzionali. */
  clustersInRange({ start, end, severity, service, q, sort = 'count', limit = 500 }) {
    const where = ['l.ts BETWEEN @start AND @end'];
    const params = { start, end, limit };
    if (severity) { where.push('c.severity = @severity'); params.severity = severity; }
    if (service) { where.push('c.service = @service'); params.service = service; }
    if (q) { where.push('LOWER(c.template) LIKE @q'); params.q = `%${q.toLowerCase()}%`; }
    const order = sort === 'recent' ? 'lastInRange DESC' : 'inRange DESC, lastInRange DESC';
    return db
      .prepare(`
        SELECT c.id, c.template, c.severity, c.service, c.count AS total,
               COUNT(l.id) AS inRange,
               MIN(l.ts) AS firstInRange, MAX(l.ts) AS lastInRange
        FROM clusters c
        JOIN logs l ON l.cluster_id = c.id
        WHERE ${where.join(' AND ')}
        GROUP BY c.id
        ORDER BY ${order}
        LIMIT @limit`)
      .all(params);
  },

  clusterDetail(id, start, end, limit = 20) {
    const cluster = stmt.clusterById.get(id);
    if (!cluster) return null;
    const samples = stmt.samples.all(id, start, end, limit).map((s) => ({
      ...s,
      attributes: s.attributes ? JSON.parse(s.attributes) : null,
    }));
    return { cluster, samples };
  },

  deleteCluster: (id) => stmt.deleteCluster.run(id),
  stats: () => stmt.stats.get(),
  meta: () => ({
    severities: stmt.metaSeverities.all().map((r) => r.severity),
    services: stmt.metaServices.all().map((r) => r.service),
  }),
};
