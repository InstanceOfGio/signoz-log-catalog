import { test } from 'node:test';
import assert from 'node:assert/strict';
import { iso, range, shapeDigest, baselineWindow, classifyTrends } from '../src/lib/insights';
import type { DigestRaw, TrendCountRow } from '../src/types';

const H = 60 * 60 * 1000;
const T0 = Date.parse('2026-07-30T00:00:00Z');

// ---------- iso / range ----------

test('iso: seconds precision, null-safe', () => {
  assert.equal(iso(T0), '2026-07-30T00:00:00Z');
  assert.equal(iso(null), null);
  assert.equal(iso(Number.NaN), null);
});

test('range: carries both epoch ms and the readable pair', () => {
  const r = range(T0, T0 + 24 * H);
  assert.deepEqual(r, {
    start: T0,
    end: T0 + 24 * H,
    from: '2026-07-30T00:00:00Z',
    to: '2026-07-31T00:00:00Z',
    hours: 24,
  });
});

test('range: fractional windows keep two decimals of hours', () => {
  assert.equal(range(T0, T0 + 90 * 60 * 1000).hours, 1.5);
});

// ---------- shapeDigest ----------

const rawDigest = (over: Partial<DigestRaw> = {}): DigestRaw => ({
  logs: 1000,
  clusters: 3,
  bySeverity: [
    { severity: 'ERROR', logs: 900 },
    { severity: '', logs: 100 },
  ],
  services: [{ service: 'bs-food', logs: 1000, clusters: 3 }],
  top: [
    {
      id: 1,
      fingerprint: 'a'.repeat(40),
      template: 'connection refused to ‹ip›',
      environment: 'prod',
      severity: 'ERROR',
      service: 'bs-food',
      total: 5000,
      inRange: 400,
      firstInRange: T0,
      lastInRange: T0 + H,
      sample: 'connection refused to 10.0.0.1',
      lastTraceId: 'abc123',
    },
  ],
  ...over,
});

test('shapeDigest: shares are relative to logs in range, all-time count kept separate', () => {
  const d = shapeDigest(rawDigest(), { start: T0, end: T0 + 24 * H, top: 10 });
  assert.equal(d.top[0].count, 400);
  assert.equal(d.top[0].share, 0.4);
  assert.equal(d.top[0].total, 5000);
  assert.equal(d.top[0].lastSeen, '2026-07-30T01:00:00Z');
});

test('shapeDigest: empty severity is labelled, not dropped', () => {
  const d = shapeDigest(rawDigest(), { start: T0, end: T0 + H });
  assert.deepEqual(d.totals.bySeverity, { ERROR: 900, '(none)': 100 });
});

test('shapeDigest: an empty catalog produces zeroes instead of NaN shares', () => {
  const d = shapeDigest(rawDigest({ logs: 0, clusters: 0, bySeverity: [], services: [], top: [] }), {
    start: T0,
    end: T0 + H,
  });
  assert.equal(d.totals.logs, 0);
  assert.deepEqual(d.top, []);
  assert.deepEqual(d.truncated, { clusters: false, shown: 0, total: 0 });
});

test('shapeDigest: truncation is reported when more clusters exist than were shown', () => {
  const d = shapeDigest(rawDigest({ clusters: 87 }), { start: T0, end: T0 + H, top: 1 });
  assert.deepEqual(d.truncated, { clusters: true, shown: 1, total: 87 });
});

test('shapeDigest: trace links come from the injected linker, absent without one', () => {
  const withLink = shapeDigest(rawDigest(), {
    start: T0,
    end: T0 + H,
    // The linker is handed the cluster's own environment, so a digest spanning
    // installations still links each trace into the right SigNoz.
    traceUrlFor: (id, env) => (id ? `https://signoz-${env}.example/trace/${id}` : null),
  });
  assert.equal(withLink.top[0].traceUrl, 'https://signoz-prod.example/trace/abc123');
  assert.equal(shapeDigest(rawDigest(), { start: T0, end: T0 + H }).top[0].traceUrl, null);
});

// ---------- baselineWindow ----------

test('baselineWindow: same length, immediately before, no overlap on the boundary', () => {
  const b = baselineWindow(T0, T0 + 24 * H);
  assert.equal(b.start, T0 - 24 * H);
  assert.equal(b.end, T0 - 1);
  assert.equal(b.end < T0, true);
});

// ---------- classifyTrends ----------

const row = (id: number, current: number, baseline: number, environment = 'prod'): TrendCountRow => ({
  id,
  fingerprint: String(id).padStart(40, '0'),
  template: `template ${id}`,
  environment,
  severity: 'ERROR',
  service: 'bs-food',
  current,
  baseline,
});

test('classifyTrends: sorts clusters into new, spiking, resolved and stable', () => {
  const t = classifyTrends([row(1, 120, 0), row(2, 900, 120), row(3, 0, 300), row(4, 100, 90)], {
    start: T0,
    end: T0 + 24 * H,
  });
  assert.deepEqual(
    t.new.map((i) => i.id),
    [1],
  );
  assert.deepEqual(
    t.spiking.map((i) => i.id),
    [2],
  );
  assert.deepEqual(
    t.resolved.map((i) => i.id),
    [3],
  );
  assert.equal(t.stable, 1);
  assert.equal(t.spiking[0].factor, 7.5);
  assert.equal(t.resolved[0].count, 0);
  assert.equal(t.resolved[0].baselineCount, 300);
});

test('classifyTrends: minDelta keeps small absolute jumps out of the spike bucket', () => {
  // 1 → 3 triples but adds 2 occurrences: noise, not a spike.
  const t = classifyTrends([row(1, 3, 1)], { start: T0, end: T0 + H });
  assert.deepEqual(t.spiking, []);
  assert.equal(t.stable, 1);
  // With minDelta lowered it qualifies, which is what the knob is for.
  const loose = classifyTrends([row(1, 3, 1)], { start: T0, end: T0 + H, minDelta: 1 });
  assert.equal(loose.spiking.length, 1);
});

test('classifyTrends: factor is respected as a threshold', () => {
  const rows = [row(1, 200, 100)]; // exactly 2x, delta 100
  assert.equal(classifyTrends(rows, { start: T0, end: T0 + H, factor: 2 }).spiking.length, 1);
  assert.equal(classifyTrends(rows, { start: T0, end: T0 + H, factor: 3 }).spiking.length, 0);
});

test('classifyTrends: buckets are capped by top and the cut is reported', () => {
  const many = [row(1, 10, 0), row(2, 30, 0), row(3, 20, 0)];
  const t = classifyTrends(many, { start: T0, end: T0 + H, top: 2 });
  assert.deepEqual(
    t.new.map((i) => i.id),
    [2, 3],
  ); // highest counts first
  assert.equal(t.truncated.new, true);
  assert.equal(t.truncated.spiking, false);
});

test('classifyTrends: resolved entries are ranked by what they used to be', () => {
  const t = classifyTrends([row(1, 0, 10), row(2, 0, 900)], { start: T0, end: T0 + H });
  assert.deepEqual(
    t.resolved.map((i) => i.id),
    [2, 1],
  );
});

test('classifyTrends: windows and thresholds are echoed back for the caller', () => {
  const t = classifyTrends([], { start: T0, end: T0 + 24 * H, factor: 3, minDelta: 7 });
  assert.equal(t.current.from, '2026-07-30T00:00:00Z');
  assert.equal(t.baseline.from, '2026-07-29T00:00:00Z');
  assert.deepEqual(t.thresholds, { factor: 3, minDelta: 7 });
  assert.equal(t.stable, 0);
});
