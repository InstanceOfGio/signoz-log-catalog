'use strict';
const assert = require('assert');
const { normalize, similarity, mergeTemplates, extractMessage } = require('../lib/clustering');

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (err) {
    console.error(`FAIL  ${name}\n      ${err.message}`);
    process.exitCode = 1;
  }
}

test('stesso template a meno di id e numeri → stessa normalizzazione', () => {
  const a = normalize('Failed to process order 3f2c9e1a-1b2c-4d5e-8f90-aabbccddeeff after 3 retries');
  const b = normalize('Failed to process order 99999999-0000-4d5e-8f90-000000000000 after 5 retries');
  assert.strictEqual(a.join(' '), b.join(' '));
  assert.ok(a.includes('‹uuid›') && a.includes('‹num›'));
});

test('timestamp, ip, durate e hex vengono mascherati', () => {
  const t = normalize('2026-07-23T10:15:00.123Z timeout to 10.0.4.21:6379 after 250ms trace=deadbeefcafe1234').join(' ');
  assert.ok(t.includes('‹ts›'), 'ts: ' + t);
  assert.ok(t.includes('‹ip›'), 'ip: ' + t);
  assert.ok(t.includes('‹dur›'), 'dur: ' + t);
  assert.ok(t.includes('‹hex›'), 'hex: ' + t);
});

test('body JSON → usa il campo message', () => {
  const msg = extractMessage(JSON.stringify({ level: 'error', message: 'Payment failed for tx 42', extra: { huge: 'x'.repeat(500) } }));
  assert.ok(msg.includes('Payment failed'));
});

test('body JSON annidato → err.message + prima riga di stack', () => {
  const msg = extractMessage(JSON.stringify({ err: { message: 'boom', stack: 'TypeError: boom\n    at x.js:1' } }));
  assert.ok(msg.includes('boom'));
});

test('similarità alta per varianti dello stesso log', () => {
  const a = normalize('Timeout connecting to redis at 10.0.0.1:6379 (waited 120ms)');
  const b = normalize('Timeout connecting to redis at 10.9.9.9:6379 (waited 950ms)');
  assert.ok(similarity(a, b) >= 0.9, String(similarity(a, b)));
});

test('similarità bassa per log diversi', () => {
  const a = normalize('Timeout connecting to redis at 10.0.0.1:6379');
  const b = normalize('Kafka consumer lag on topic food-events partition 3');
  assert.ok(similarity(a, b) < 0.5, String(similarity(a, b)));
});

test('merge: i token divergenti diventano ‹*›', () => {
  const merged = mergeTemplates(
    'Connection to db-primary refused'.split(' '),
    'Connection to db-replica refused'.split(' ')
  ).join(' ');
  assert.strictEqual(merged, 'Connection to ‹*› refused');
});

test('query string mascherata, path preservato', () => {
  const t = normalize('GET https://api.example.com/v1/orders?id=42&x=y returned 500').join(' ');
  assert.ok(t.includes('/v1/orders?‹qs›'), t);
});

console.log(`\n${passed} test superati.`);
