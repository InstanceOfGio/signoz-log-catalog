'use strict';
/*
 * Finto SigNoz per provare l'app senza toccare la produzione:
 *   1) node test/mock-signoz.js            (porta 4319)
 *   2) SIGNOZ_BASE_URL=http://localhost:4319 npm start
 * Risponde a /api/v5/query_range con log ERROR/WARN/FATAL sintetici.
 */
const http = require('http');
const crypto = require('crypto');

const PORT = process.env.MOCK_PORT || 4319;

const rand = (n) => Math.floor(Math.random() * n);
const uuid = () => crypto.randomUUID();
const ip = () => `10.${rand(255)}.${rand(255)}.${rand(255)}`;

const TEMPLATES = [
  () => ({ sev: 'ERROR', body: `Failed to process order ${uuid()} after ${1 + rand(5)} retries: connection reset` }),
  () => ({ sev: 'ERROR', body: `Timeout connecting to redis at ${ip()}:6379 (waited ${100 + rand(900)}ms)` }),
  () => ({ sev: 'ERROR', body: JSON.stringify({ level: 'error', message: `Payment gateway returned 502 for tx ${uuid()}`, amount: rand(10000) / 100, gateway: 'stripe' }) }),
  () => ({ sev: 'WARN', body: `Slow query detected: SELECT * FROM orders WHERE user_id = ${rand(99999)} took ${500 + rand(3000)}ms` }),
  () => ({ sev: 'WARN', body: `Retrying webhook delivery to https://partner.example.com/hooks?attempt=${1 + rand(4)}&id=${uuid()}` }),
  () => ({ sev: 'FATAL', body: `OutOfMemoryError: Java heap space\n\tat com.bsfood.OrderProcessor.process(OrderProcessor.java:${rand(500)})\n\tat com.bsfood.Worker.run(Worker.java:${rand(200)})` }),
  () => ({ sev: 'ERROR', body: JSON.stringify({ err: { message: `Cannot read properties of undefined (reading 'items')`, stack: `TypeError: Cannot read properties of undefined (reading 'items')\n    at buildCart (/app/src/cart.js:${rand(300)}:15)` }, requestId: uuid() }) }),
  () => ({ sev: 'ERROR', body: `Kafka consumer lag on topic food-events partition ${rand(12)}: ${1000 + rand(50000)} messages behind` }),
];

// dataset stabile per la durata del processo, ordinato per timestamp desc
const NOW = Date.now();
const DATASET = Array.from({ length: 700 }, (_, i) => {
  const { sev, body } = TEMPLATES[rand(TEMPLATES.length)]();
  return {
    timestamp: new Date(NOW - i * 45_000 - rand(30_000)).toISOString(),
    data: {
      id: `mock_${String(i).padStart(6, '0')}`,
      body,
      severity_text: sev,
      attributes_string: { 'http.method': ['GET', 'POST'][rand(2)], pod: `bs-food-${rand(4)}` },
      resources_string: { 'service.name': 'bs-food' },
    },
  };
}).sort((a, b) => (a.timestamp < b.timestamp ? 1 : -1));

http
  .createServer((req, res) => {
    if (req.method !== 'POST' || !req.url.includes('/query_range')) {
      res.writeHead(404).end('not found');
      return;
    }
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      let payload = {};
      try { payload = JSON.parse(raw); } catch { /* ignore */ }
      const spec = payload?.compositeQuery?.queries?.[0]?.spec || {};
      const offset = spec.offset || 0;
      const limit = spec.limit || 100;
      const start = payload.start || 0;
      const end = payload.end || Date.now();

      const inRange = DATASET.filter((r) => {
        const t = Date.parse(r.timestamp);
        return t >= start && t <= end;
      });
      const rows = inRange.slice(offset, offset + limit);
      console.log(`[mock] ${req.url} offset=${offset} limit=${limit} → ${rows.length}/${inRange.length} righe`);

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'success', data: { results: [{ queryName: 'A', rows }] } }));
    });
  })
  .listen(PORT, () => console.log(`Mock SigNoz su http://localhost:${PORT} (${DATASET.length} log sintetici)`));
