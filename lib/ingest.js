'use strict';
const crypto = require('crypto');
const config = require('./config');
const db = require('./db');
const signoz = require('./signoz');
const { Clusterer } = require('./clustering');

const clusterer = new Clusterer(db);

/** Id sintetico quando SigNoz non fornisce l'id del log (dedup comunque garantita). */
function syntheticId(log) {
  return 'syn_' + crypto.createHash('sha1').update(`${log.ts}|${log.severity}|${log.body}`).digest('hex');
}

/**
 * Scarica i log da SigNoz nell'intervallo e li ingerisce nel catalogo.
 * Ritorna un riepilogo { fetched, inserted, duplicates, clustersTouched, apiVersion, truncated, expression }.
 */
async function runFetch({ start, end, services, excludeSeverities, extraFilter, maxLogs, onPage }) {
  const t0 = Date.now();
  const result = await signoz.fetchLogs({ start, end, services, excludeSeverities, extraFilter, maxLogs, onPage });

  let inserted = 0;
  const touched = new Set();

  const ingest = db.transaction((logs) => {
    for (const log of logs) {
      const clusterId = clusterer.resolve(log);
      const isNew = db.insertLog({
        signoz_id: log.signozId || syntheticId(log),
        cluster_id: clusterId,
        ts: log.ts,
        severity: log.severity,
        service: log.service,
        body: String(log.body).slice(0, config.maxStoredBodyChars),
        attributes: JSON.stringify(log.attributes || {}),
      });
      if (isNew) {
        inserted++;
        touched.add(clusterId);
      }
    }
  });
  ingest(result.logs);

  const summary = {
    fetched: result.logs.length,
    inserted,
    duplicates: result.logs.length - inserted,
    clustersTouched: touched.size,
    apiVersion: result.apiVersion,
    truncated: result.truncated,
    expression: result.expression,
    durationMs: Date.now() - t0,
  };

  db.insertFetchRun({
    ran_at: t0,
    range_start: start,
    range_end: end,
    filter_expr: result.expression,
    fetched: summary.fetched,
    inserted: summary.inserted,
    duplicates: summary.duplicates,
    duration_ms: summary.durationMs,
    api_version: result.apiVersion,
  });

  return summary;
}

module.exports = { runFetch };
