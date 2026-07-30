import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractMessage, normalize, fingerprint, similarity, mergeTemplates, Clusterer } from '../src/lib/clustering';

// ---------- extractMessage ----------

test('extractMessage: plain text passes through unchanged', () => {
  assert.equal(extractMessage('connection refused'), 'connection refused');
});

test('extractMessage: pulls the message field out of a JSON body', () => {
  assert.equal(extractMessage('{"level":"error","message":"db down"}'), 'db down');
});

test('extractMessage: nested err.message is found', () => {
  assert.equal(extractMessage('{"err":{"message":"boom"}}'), 'boom');
});

test('extractMessage: JSON with no message field falls back to its key shape', () => {
  assert.equal(extractMessage('{"foo":1,"bar":2}'), 'json{bar,foo}');
});

// ---------- normalize (masking) ----------

test('normalize: masks numbers, ips and durations into placeholders', () => {
  const s = normalize('user 12345 from 10.0.0.1 failed after 154ms').join(' ');
  assert.ok(s.includes('‹num›'), s);
  assert.ok(s.includes('‹ip›'), s);
  assert.ok(s.includes('‹dur›'), s);
});

test('normalize: two logs differing only by ids yield the SAME template', () => {
  const a = normalize('order 111 shipped to user 222').join(' ');
  const b = normalize('order 333 shipped to user 444').join(' ');
  assert.equal(a, b);
});

test('normalize: uuid and long hex are masked', () => {
  const s = normalize('trace 550e8400-e29b-41d4-a716-446655440000 hash abcdef1234567890').join(' ');
  assert.ok(s.includes('‹uuid›'), s);
  assert.ok(s.includes('‹hex›'), s);
});

// ---------- fingerprint ----------

test('fingerprint: deterministic, and sensitive to severity + service', () => {
  const t = ['hello', '‹num›'];
  assert.equal(fingerprint('ERROR', 'svc', t), fingerprint('ERROR', 'svc', t));
  assert.notEqual(fingerprint('ERROR', 'svc', t), fingerprint('WARN', 'svc', t));
  assert.notEqual(fingerprint('ERROR', 'svc', t), fingerprint('ERROR', 'other', t));
});

// ---------- similarity ----------

test('similarity: identical token lists = 1', () => {
  assert.equal(similarity(['a', 'b', 'c'], ['a', 'b', 'c']), 1);
});

test('similarity: length gap > 30% short-circuits to 0', () => {
  assert.equal(similarity(['a'], ['a', 'b', 'c', 'd', 'e']), 0);
});

test('similarity: any two placeholders count as a match', () => {
  assert.equal(similarity(['x', '‹num›', 'z'], ['x', '‹uuid›', 'z']), 1);
});

// ---------- mergeTemplates ----------

test('mergeTemplates: divergent tokens collapse to ‹*›', () => {
  const merged = mergeTemplates(
    ['Connection', 'to', 'db-primary', 'refused'],
    ['Connection', 'to', 'db-replica', 'refused'],
  );
  assert.deepEqual(merged, ['Connection', 'to', '‹*›', 'refused']);
});

// ---------- Clusterer (with an in-memory fake DB) ----------

function makeFakeDb() {
  let nextId = 1;
  const clusters: Array<{
    id: number;
    fingerprint: string;
    template: string;
    environment: string;
    severity: string;
    service: string;
  }> = [];
  const fingerprints: Array<{ fingerprint: string; cluster_id: number }> = [];
  return {
    _clusters: clusters,
    allClustersForCache: () =>
      clusters.map((c) => ({
        id: c.id,
        template: c.template,
        environment: c.environment,
        severity: c.severity,
        service: c.service,
      })),
    allFingerprints: () => fingerprints.slice(),
    insertCluster: (row: {
      fingerprint: string;
      template: string;
      environment: string;
      severity: string;
      service: string;
    }) => {
      const id = nextId++;
      clusters.push({ id, ...row });
      fingerprints.push({ fingerprint: row.fingerprint, cluster_id: id });
      return id;
    },
    addFingerprint: (fp: string, clusterId: number) => {
      fingerprints.push({ fingerprint: fp, cluster_id: clusterId });
    },
    updateClusterTemplate: (id: number, template: string) => {
      const c = clusters.find((x) => x.id === id);
      if (c) c.template = template;
    },
  };
}

test('Clusterer: identical logs (modulo ids) collapse into one cluster', () => {
  const db = makeFakeDb();
  const c = new Clusterer(db as any);
  const id1 = c.resolve({
    environment: 'default',
    severity: 'ERROR',
    service: 'svc',
    body: 'timeout after 100ms',
    ts: 1,
  });
  const id2 = c.resolve({
    environment: 'default',
    severity: 'ERROR',
    service: 'svc',
    body: 'timeout after 250ms',
    ts: 2,
  });
  assert.equal(id1, id2);
  assert.equal(db._clusters.length, 1);
});

test('Clusterer: same body but different severity → different clusters', () => {
  const db = makeFakeDb();
  const c = new Clusterer(db as any);
  const a = c.resolve({ environment: 'default', severity: 'ERROR', service: 'svc', body: 'disk full', ts: 1 });
  const b = c.resolve({ environment: 'default', severity: 'WARN', service: 'svc', body: 'disk full', ts: 2 });
  assert.notEqual(a, b);
  assert.equal(db._clusters.length, 2);
});

test('Clusterer: fuzzy-merges near-identical templates and generalizes the diff', () => {
  const db = makeFakeDb();
  const c = new Clusterer(db as any);
  // 11 tokens, differing in exactly one → similarity ≈ 0.91, well above the default 0.72
  c.resolve({
    environment: 'default',
    severity: 'ERROR',
    service: 'svc',
    body: 'user session token for account alpha expired during checkout at gateway',
    ts: 1,
  });
  c.resolve({
    environment: 'default',
    severity: 'ERROR',
    service: 'svc',
    body: 'user session token for account bravo expired during checkout at gateway',
    ts: 2,
  });
  assert.equal(db._clusters.length, 1);
  assert.ok(db._clusters[0].template.includes('‹*›'), db._clusters[0].template);
});
