/**
 * Integration tests for the aggregate SQL in db.ts, against a real (temporary) SQLite
 * file. Everything else in the suite is pure; these queries are not, and a GROUP BY with
 * correlated subqueries is exactly the kind of thing that silently returns the wrong
 * number. DB_PATH is set before the module is imported, so the singleton opens the temp
 * file and never touches a real catalog.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dbFile = path.join(os.tmpdir(), `slc-queries-${process.pid}.db`);
process.env.DB_PATH = dbFile;

const H = 60 * 60 * 1000;
const NOW = Date.parse('2026-07-30T12:00:00Z');

type Db = (typeof import('../src/lib/db'))['default'];

/**
 * Two environments over two days.
 *
 * `prod` — two services, four clusters, one of each trend bucket:
 *  - "steady"   40 logs in each window        → stable
 *  - "spiking"  5 yesterday, 100 today        → spiking
 *  - "fresh"    only today                    → new
 *  - "gone"     only yesterday                → resolved
 *
 * `staging` — one cluster with the *same* template and service as prod's "steady", which
 * is what proves the scoping: it must never be counted in, or merged into, prod's numbers.
 */
async function seeded(): Promise<Db> {
  const db = (await import('../src/lib/db')).default;
  if (db.stats().clusters > 0) return db; // the module is a singleton: seed once

  const add = (fingerprint: string, environment: string, service: string, template: string, severity = 'ERROR') =>
    db.insertCluster({ fingerprint, template, environment, severity, service, ts: NOW });

  const log = (
    clusterId: number,
    ts: number,
    i: number,
    environment: string,
    service: string,
    severity = 'ERROR',
    traceId?: string,
  ) =>
    db.insertLog({
      signoz_id: `${environment}:${clusterId}-${i}`,
      cluster_id: clusterId,
      ts,
      environment,
      severity,
      service,
      body: `body of ${clusterId} #${i} ${'x'.repeat(500)}`,
      attributes: JSON.stringify(traceId ? { trace_id: traceId } : {}),
      source: 'test',
    });

  const steady = add('a'.repeat(40), 'prod', 'bs-food', 'steady ‹num›');
  const spiking = add('b'.repeat(40), 'prod', 'bs-food', 'spiking ‹num›');
  const fresh = add('c'.repeat(40), 'prod', 'bs-cart', 'fresh ‹num›', 'FATAL');
  const gone = add('d'.repeat(40), 'prod', 'bs-cart', 'gone ‹num›');
  const stagingSteady = add('e'.repeat(40), 'staging', 'bs-food', 'steady ‹num›');

  for (let i = 0; i < 40; i++) log(steady, NOW - 2 * H, i, 'prod', 'bs-food');
  for (let i = 0; i < 40; i++) log(steady, NOW - 26 * H, i + 100, 'prod', 'bs-food');
  for (let i = 0; i < 100; i++)
    log(spiking, NOW - 1 * H, i, 'prod', 'bs-food', 'ERROR', i === 99 ? 'trace-99' : undefined);
  for (let i = 0; i < 5; i++) log(spiking, NOW - 25 * H, i + 100, 'prod', 'bs-food');
  for (let i = 0; i < 12; i++) log(fresh, NOW - 3 * H, i, 'prod', 'bs-cart', 'FATAL');
  for (let i = 0; i < 30; i++) log(gone, NOW - 27 * H, i, 'prod', 'bs-cart');
  for (let i = 0; i < 7; i++) log(stagingSteady, NOW - 2 * H, i, 'staging', 'bs-food');
  return db;
}

after(() => {
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(dbFile + suffix, { force: true });
});

// ---------- digest ----------

test('digest: totals, severity and service breakdowns cover only the window', async () => {
  const db = await seeded();
  const raw = db.digest({ start: NOW - 24 * H, end: NOW, environment: 'prod', top: 10 });
  // today: 40 steady + 100 spiking + 12 fresh = 152
  assert.equal(raw.logs, 152);
  assert.equal(raw.clusters, 3);
  assert.deepEqual(raw.bySeverity, [
    { severity: 'ERROR', logs: 140 },
    { severity: 'FATAL', logs: 12 },
  ]);
  assert.deepEqual(raw.services, [
    { service: 'bs-food', logs: 140, clusters: 2 },
    { service: 'bs-cart', logs: 12, clusters: 1 },
  ]);
});

test('digest: top clusters are ranked by occurrences in range, with all-time count beside', async () => {
  const db = await seeded();
  const raw = db.digest({ start: NOW - 24 * H, end: NOW, environment: 'prod', top: 10 });
  assert.deepEqual(
    raw.top.map((r) => [r.template, r.inRange]),
    [
      ['spiking ‹num›', 100],
      ['steady ‹num›', 40],
      ['fresh ‹num›', 12],
    ],
  );
  const spiking = raw.top[0];
  assert.equal(spiking.total, 105); // 100 today + 5 yesterday, all-time
  assert.equal(spiking.lastTraceId, 'trace-99');
  assert.equal(spiking.firstInRange, NOW - 1 * H);
});

test('digest: the sample body is truncated by maxBody in SQL', async () => {
  const db = await seeded();
  const short = db.digest({ start: NOW - 24 * H, end: NOW, environment: 'prod', top: 1, maxBody: 40 });
  assert.equal(short.top[0].sample?.length, 40);
  const longer = db.digest({ start: NOW - 24 * H, end: NOW, environment: 'prod', top: 1, maxBody: 200 });
  assert.equal(longer.top[0].sample?.length, 200);
});

test('digest: the service filter narrows totals as well as the top list', async () => {
  const db = await seeded();
  const raw = db.digest({ start: NOW - 24 * H, end: NOW, environment: 'prod', service: 'bs-cart', top: 10 });
  assert.equal(raw.logs, 12);
  assert.equal(raw.clusters, 1);
  assert.deepEqual(
    raw.top.map((r) => r.template),
    ['fresh ‹num›'],
  );
});

test('digest: a window with no logs reports zeroes, not nulls', async () => {
  const db = await seeded();
  const raw = db.digest({ start: NOW + 10 * H, end: NOW + 20 * H });
  assert.equal(raw.logs, 0);
  assert.equal(raw.clusters, 0);
  assert.deepEqual(raw.top, []);
  assert.deepEqual(raw.bySeverity, []);
});

// ---------- trendCounts ----------

test('trendCounts: one pass yields both windows, with no double counting', async () => {
  const db = await seeded();
  const current = { start: NOW - 24 * H, end: NOW };
  const baseline = { start: NOW - 48 * H, end: NOW - 24 * H - 1 };
  const byTemplate = new Map(db.trendCounts(current, baseline, { environment: 'prod' }).map((r) => [r.template, r]));

  assert.deepEqual([byTemplate.get('steady ‹num›')?.current, byTemplate.get('steady ‹num›')?.baseline], [40, 40]);
  assert.deepEqual([byTemplate.get('spiking ‹num›')?.current, byTemplate.get('spiking ‹num›')?.baseline], [100, 5]);
  assert.deepEqual([byTemplate.get('fresh ‹num›')?.current, byTemplate.get('fresh ‹num›')?.baseline], [12, 0]);
  assert.deepEqual([byTemplate.get('gone ‹num›')?.current, byTemplate.get('gone ‹num›')?.baseline], [0, 30]);
});

test('trendCounts: clusters outside both windows are not returned at all', async () => {
  const db = await seeded();
  const rows = db.trendCounts(
    { start: NOW + 10 * H, end: NOW + 11 * H },
    { start: NOW + 9 * H, end: NOW + 10 * H - 1 },
  );
  assert.deepEqual(rows, []);
});

test('trendCounts: the service filter applies to both windows', async () => {
  const db = await seeded();
  const rows = db.trendCounts(
    { start: NOW - 24 * H, end: NOW },
    { start: NOW - 48 * H, end: NOW - 24 * H - 1 },
    { environment: 'prod', service: 'bs-cart' },
  );
  assert.deepEqual(
    rows.map((r) => [r.template, r.current, r.baseline]).sort(),
    [
      ['fresh ‹num›', 12, 0],
      ['gone ‹num›', 0, 30],
    ].sort(),
  );
});

// ---------- environment scoping ----------

test('digest: an environment scope excludes another environment sharing the same template', async () => {
  const db = await seeded();
  const prod = db.digest({ start: NOW - 24 * H, end: NOW, environment: 'prod', top: 10 });
  const staging = db.digest({ start: NOW - 24 * H, end: NOW, environment: 'staging', top: 10 });
  const both = db.digest({ start: NOW - 24 * H, end: NOW, top: 10 });

  assert.equal(prod.logs, 152);
  assert.equal(staging.logs, 7);
  assert.equal(both.logs, 159); // no environment given: the whole catalog
  // Same template and service in both, but two clusters with separate counts.
  assert.equal(staging.top[0].template, 'steady ‹num›');
  assert.equal(staging.top[0].inRange, 7);
  assert.notEqual(staging.top[0].id, prod.top.find((c) => c.template === 'steady ‹num›')?.id);
});

test("digest: the top list carries each cluster's environment", async () => {
  const db = await seeded();
  const both = db.digest({ start: NOW - 24 * H, end: NOW, top: 10 });
  assert.deepEqual(new Set(both.top.map((c) => c.environment)), new Set(['prod', 'staging']));
});

test('trendCounts: staging noise stays out of prod trends', async () => {
  const db = await seeded();
  const current = { start: NOW - 24 * H, end: NOW };
  const baseline = { start: NOW - 48 * H, end: NOW - 24 * H - 1 };
  const prod = db.trendCounts(current, baseline, { environment: 'prod' });
  const staging = db.trendCounts(current, baseline, { environment: 'staging' });

  assert.equal(
    prod.every((r) => r.environment === 'prod'),
    true,
  );
  // staging's cluster only exists in the current window, so it reads as new — and does so
  // without inflating prod's "steady" cluster, which stays 40 vs 40.
  assert.deepEqual(
    staging.map((r) => [r.current, r.baseline]),
    [[7, 0]],
  );
  const steady = prod.find((r) => r.template === 'steady ‹num›');
  assert.deepEqual([steady?.current, steady?.baseline], [40, 40]);
});

test('meta: environments present in the catalog are listed', async () => {
  const db = await seeded();
  assert.deepEqual(db.meta().environments, ['prod', 'staging']);
});

// ---------- resolveClusterRef ----------

test('resolveClusterRef: numeric ids, full fingerprints and prefixes all resolve', async () => {
  const db = await seeded();
  const cluster = db.digest({ start: NOW - 24 * H, end: NOW, environment: 'prod', top: 1 }).top[0];
  assert.ok(cluster);
  assert.equal(db.resolveClusterRef(String(cluster.id)), cluster.id);
  assert.equal(db.resolveClusterRef(cluster.fingerprint), cluster.id);
  assert.equal(db.resolveClusterRef(cluster.fingerprint.slice(0, 8)), cluster.id);
  assert.equal(db.resolveClusterRef(cluster.fingerprint.toUpperCase()), cluster.id);
});

test('resolveClusterRef: unknown and too-short references resolve to nothing', async () => {
  const db = await seeded();
  assert.equal(db.resolveClusterRef('f'.repeat(40)), null);
  assert.equal(db.resolveClusterRef('abc'), null); // under the 8-char floor
  assert.equal(db.resolveClusterRef('not-hex-at-all'), null);
});
