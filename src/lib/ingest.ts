import crypto from 'node:crypto';
import config from './config';
import db from './db';
import { sourceFor } from './sources';
import { Clusterer, LEGACY_ENVIRONMENT } from './clustering';
import type { Environment, LogSource, NormalizedLog, FetchSummary, FetchLogsParams } from '../types';

const clusterer = new Clusterer(db);

/** Synthetic id used when the source does not provide a log id (dedup still guaranteed). */
function syntheticId(log: NormalizedLog): string {
  return 'syn_' + crypto.createHash('sha1').update(`${log.ts}|${log.severity}|${log.body}`).digest('hex');
}

/**
 * The dedup key is scoped per environment: two installations can hand out the same log id
 * (and identical logs produce identical synthetic ids), and `logs.signoz_id` is UNIQUE —
 * unscoped, the second environment's copy would be silently swallowed as a duplicate.
 * The legacy environment keeps bare ids so rows ingested before this are still recognised.
 */
function dedupKey(environment: Environment, log: NormalizedLog): string {
  const id = log.sourceId || syntheticId(log);
  return environment.id === LEGACY_ENVIRONMENT ? id : `${environment.id}:${id}`;
}

/**
 * Fetches logs from one environment's source in the interval and ingests them into the
 * catalog. Returns a summary { fetched, inserted, duplicates, clustersTouched, apiVersion,
 * truncated, expression }.
 *
 * The environment is what scopes the resulting clusters, so it is a required argument
 * rather than something read from config: a fetch always names the installation it
 * targets. The source is injectable (deps.source) for tests and alternate adapters.
 */
export async function runFetch(
  environment: Environment,
  params: FetchLogsParams,
  deps: { source?: LogSource } = {},
): Promise<FetchSummary> {
  const source = deps.source ?? sourceFor(environment);
  const { start, end, services, excludeSeverities, extraFilter, maxLogs, onPage } = params;
  const t0 = Date.now();
  const result = await source.fetchLogs({ start, end, services, excludeSeverities, extraFilter, maxLogs, onPage });

  let inserted = 0;
  const touched = new Set<number>();

  const ingest = db.transaction((logs: NormalizedLog[]) => {
    for (const log of logs) {
      const clusterId = clusterer.resolve({ ...log, environment: environment.id });
      const isNew = db.insertLog({
        signoz_id: dedupKey(environment, log),
        cluster_id: clusterId,
        ts: log.ts,
        environment: environment.id,
        severity: log.severity,
        service: log.service,
        body: String(log.body).slice(0, config.maxStoredBodyChars),
        attributes: JSON.stringify(log.attributes || {}),
        source: source.id,
      });
      if (isNew) {
        inserted++;
        touched.add(clusterId);
      }
    }
  });
  ingest(result.logs);

  const summary: FetchSummary = {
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
