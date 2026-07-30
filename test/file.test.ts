import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeFileRow, filterLogs } from '../src/lib/sources/file';
import type { NormalizedLog, FetchLogsParams } from '../src/types';

// ---------- normalizeFileRow ----------

test('normalizeFileRow: standard fields (time/level/service/message)', () => {
  const n = normalizeFileRow({ time: '2026-07-24T10:15:03Z', level: 'error', service: 'api', message: 'boom' });
  assert.equal(n.severity, 'ERROR');
  assert.equal(n.service, 'api');
  assert.equal(n.body, 'boom');
  assert.equal(n.ts, Date.parse('2026-07-24T10:15:03Z'));
});

test('normalizeFileRow: alternate field names (timestamp/severity_text/service.name/body)', () => {
  const n = normalizeFileRow({ timestamp: 1784880000000, severity_text: 'warn', 'service.name': 'db', body: 'slow' });
  assert.equal(n.severity, 'WARN');
  assert.equal(n.service, 'db');
  assert.equal(n.body, 'slow');
  assert.equal(n.ts, 1784880000000);
});

test('normalizeFileRow: unconsumed keys become attributes; trace_id is preserved', () => {
  const n = normalizeFileRow({ msg: 'x', service: 'api', trace_id: 'abc', region: 'eu' });
  assert.equal(n.attributes.trace_id, 'abc');
  assert.equal(n.attributes.region, 'eu');
  assert.ok(!('msg' in n.attributes), 'consumed keys must not leak into attributes');
});

test('normalizeFileRow: non-object line falls back to raw body', () => {
  const n = normalizeFileRow('plain text line');
  assert.equal(n.body, 'plain text line');
  assert.equal(n.severity, '');
  assert.equal(n.service, '');
});

test('normalizeFileRow: id becomes sourceId (for dedup)', () => {
  assert.equal(normalizeFileRow({ id: 'log-9', message: 'x' }).sourceId, 'log-9');
  assert.equal(normalizeFileRow({ message: 'x' }).sourceId, null);
});

// ---------- filterLogs ----------

const mk = (over: Partial<NormalizedLog>): NormalizedLog => ({
  sourceId: null,
  ts: 1000,
  severity: 'ERROR',
  service: 'api',
  body: 'connection refused',
  attributes: {},
  ...over,
});

const params = (over: Partial<FetchLogsParams>): FetchLogsParams => ({ start: 0, end: 1e15, ...over });

test('filterLogs: time range excludes out-of-window logs', () => {
  const logs = [mk({ ts: 500 }), mk({ ts: 1500 }), mk({ ts: 2500 })];
  const out = filterLogs(logs, params({ start: 1000, end: 2000 }));
  assert.deepEqual(
    out.map((l) => l.ts),
    [1500],
  );
});

test('filterLogs: services filter keeps only listed services', () => {
  const logs = [mk({ service: 'api' }), mk({ service: 'db' })];
  const out = filterLogs(logs, params({ services: ['db'] }));
  assert.deepEqual(
    out.map((l) => l.service),
    ['db'],
  );
});

test('filterLogs: excludeSeverities drops matching severities (case-insensitive)', () => {
  const logs = [mk({ severity: 'ERROR' }), mk({ severity: 'INFO' })];
  const out = filterLogs(logs, params({ excludeSeverities: ['info'] }));
  assert.deepEqual(
    out.map((l) => l.severity),
    ['ERROR'],
  );
});

test('filterLogs: extraFilter matches body as a case-insensitive substring', () => {
  const logs = [mk({ body: 'Connection refused to db' }), mk({ body: 'timeout waiting' })];
  const out = filterLogs(logs, params({ extraFilter: 'REFUSED' }));
  assert.deepEqual(
    out.map((l) => l.body),
    ['Connection refused to db'],
  );
});
