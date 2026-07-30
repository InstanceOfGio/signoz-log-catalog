import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildExpression,
  extractRows,
  toMs,
  normalizeRow,
  extractServiceNames,
  payloadServicesV2,
  fetchServices,
  fetchLogs,
} from '../src/lib/signoz';
import type { SignozResponse } from '../src/types';

// ---------- buildExpression ----------

test('buildExpression: services + excluded severities (incl. empty for no-severity logs)', () => {
  const expr = buildExpression({ services: ['bs-food'], excludeSeverities: ['INFO', 'DEBUG', ''] });
  assert.equal(expr, "service.name IN ('bs-food') AND severity_text NOT IN ('INFO', 'DEBUG', '')");
});

test('buildExpression: no arguments → empty string', () => {
  assert.equal(buildExpression({}), '');
});

test('buildExpression: extraFilter is parenthesized and AND-ed on', () => {
  const expr = buildExpression({ services: ['a'], extraFilter: "body CONTAINS 'x'" });
  assert.equal(expr, "service.name IN ('a') AND (body CONTAINS 'x')");
});

// ---------- payloadServicesV2 (ms → ns) ----------

test('payloadServicesV2: converts ms to ns strings (the 30-min UI example)', () => {
  const p = payloadServicesV2({ start: 1784874770864, end: 1784876570864 });
  assert.equal(p.start, '1784874770864000000');
  assert.equal(p.end, '1784876570864000000');
  assert.deepEqual(p.tags, []);
});

// ---------- extractServiceNames ----------

test('extractServiceNames: bare array, {data} wrapper, dedup+sort, garbage', () => {
  const arr = [{ serviceName: 'bs-food' }, { serviceName: 'bs-auth' }, { serviceName: 'bs-food' }, { nope: 1 }];
  assert.deepEqual(extractServiceNames(arr), ['bs-auth', 'bs-food']);
  assert.deepEqual(extractServiceNames({ data: arr }), ['bs-auth', 'bs-food']);
  assert.deepEqual(extractServiceNames(null), []);
  assert.deepEqual(extractServiceNames({}), []);
});

// ---------- toMs ----------

test('toMs: normalizes ns / µs / ms / s and ISO strings to epoch ms', () => {
  assert.equal(toMs(1784876570864000000), 1784876570864); // ns
  assert.equal(toMs(1784876570864000), 1784876570864); // µs
  assert.equal(toMs(1784876570864), 1784876570864); // ms
  assert.equal(toMs(1784876570), 1784876570000); // s
  assert.equal(toMs('2026-01-01T00:00:00Z'), Date.parse('2026-01-01T00:00:00Z'));
});

// ---------- extractRows ----------

test('extractRows: collects items under rows/list that have data or timestamp', () => {
  const json = { data: { results: [{ rows: [{ data: { body: 'x' } }, { timestamp: 1 }] }] } };
  assert.equal(extractRows(json).length, 2);
});

// ---------- normalizeRow ----------

test('normalizeRow: extracts id/service/severity/body/attributes + trace id', () => {
  const row = {
    timestamp: 1784876570864,
    data: {
      id: 'log-1',
      body: 'boom',
      severity_text: 'error',
      resources_string: { 'service.name': 'bs-food' },
      attributes_string: { foo: 'bar' },
      trace_id: 'abc123',
    },
  };
  const n = normalizeRow(row, 'fallback');
  assert.equal(n.sourceId, 'log-1');
  assert.equal(n.service, 'bs-food');
  assert.equal(n.severity, 'ERROR'); // upper-cased
  assert.equal(n.body, 'boom');
  assert.equal(n.attributes.foo, 'bar');
  assert.equal(n.attributes.trace_id, 'abc123');
  assert.equal(n.ts, 1784876570864);
});

test('normalizeRow: uses the fallback service when none is present', () => {
  const n = normalizeRow({ data: { body: 'x' } }, 'fallback-svc');
  assert.equal(n.service, 'fallback-svc');
});

// ---------- fetchServices (dependency-injected HTTP, no network) ----------

test('fetchServices: POSTs to /api/v2/services and returns sorted names', async () => {
  let calledUrl = '';
  const post = async (url: string): Promise<SignozResponse> => {
    calledUrl = url;
    return { status: 200, json: [{ serviceName: 'b' }, { serviceName: 'a' }], text: '' };
  };
  const out = await fetchServices({ start: 1, end: 2 }, { post });
  assert.ok(calledUrl.endsWith('/api/v2/services'), calledUrl);
  assert.deepEqual(out, ['a', 'b']);
});

test('fetchServices: throws on a non-2xx response', async () => {
  const post = async (): Promise<SignozResponse> => ({ status: 401, json: null, text: 'unauthorized' });
  await assert.rejects(() => fetchServices({ start: 1, end: 2 }, { post }));
});

// ---------- fetchLogs (dependency-injected paging, no network) ----------

test('fetchLogs: paginates until a short page, normalizes rows, echoes the expression', async () => {
  const fetchPage = async (
    _version: 'v5' | 'v4',
    params: { offset: number; limit: number },
  ): Promise<SignozResponse> => {
    const { offset, limit } = params;
    // first page is full (→ keep paging), second page is short (→ stop)
    const rows =
      offset === 0
        ? Array.from({ length: limit }, (_, i) => ({
            timestamp: 1000 + i,
            data: { id: `l${i}`, body: 'msg', severity_text: 'ERROR' },
          }))
        : [{ timestamp: 5, data: { id: 'last', body: 'msg', severity_text: 'ERROR' } }];
    return { status: 200, json: { rows }, text: '' };
  };

  const res = await fetchLogs(
    { start: 0, end: 10, services: ['svc'], excludeSeverities: ['INFO'], maxLogs: 5000 },
    { fetchPage },
  );

  assert.ok(res.logs.length > 0);
  assert.equal(res.logs[0].severity, 'ERROR');
  assert.equal(res.logs[0].service, 'svc'); // single service → used as fallback
  assert.equal(res.expression, "service.name IN ('svc') AND severity_text NOT IN ('INFO')");
});
