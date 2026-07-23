'use strict';
const path = require('path');
const express = require('express');
const config = require('./lib/config');
const db = require('./lib/db');
const { runFetch } = require('./lib/ingest');

const app = express();
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const asInt = (v, fallback) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.floor(n) : fallback;
};

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, signoz: config.signozBaseUrl, apiVersion: config.signozApiVersion });
});

app.get('/api/meta', (_req, res) => {
  res.json({
    ...db.meta(),
    stats: db.stats(),
    lastFetch: db.lastFetchRun() || null,
    defaults: {
      services: config.defaultServices,
      excludeSeverities: config.defaultExcludeSeverities,
      signozBaseUrl: config.signozBaseUrl,
    },
  });
});

// Scarica da SigNoz e ingerisce nel catalogo
app.post('/api/fetch', async (req, res) => {
  try {
    const { start, end, services, excludeSeverities, extraFilter, maxLogs } = req.body || {};
    const endMs = asInt(end, Date.now());
    const startMs = asInt(start, endMs - 60 * 60 * 1000);
    if (startMs >= endMs) return res.status(400).json({ error: "L'inizio dell'intervallo deve precedere la fine." });

    const summary = await runFetch({
      start: startMs,
      end: endMs,
      services: Array.isArray(services) ? services.filter(Boolean) : undefined,
      excludeSeverities: Array.isArray(excludeSeverities) ? excludeSeverities : undefined,
      extraFilter: typeof extraFilter === 'string' ? extraFilter : '',
      maxLogs: asInt(maxLogs, undefined),
    });
    res.json(summary);
  } catch (err) {
    res.status(502).json({ error: err.message || String(err) });
  }
});

// Cluster aggregati nell'intervallo (dal DB locale)
app.get('/api/clusters', (req, res) => {
  const end = asInt(req.query.end, Date.now());
  const start = asInt(req.query.start, end - 24 * 60 * 60 * 1000);
  const rows = db.clustersInRange({
    start,
    end,
    severity: req.query.severity || null,
    service: req.query.service || null,
    q: req.query.q || null,
    sort: req.query.sort === 'recent' ? 'recent' : 'count',
    limit: Math.min(asInt(req.query.limit, 500), 1000),
  });
  res.json({ start, end, clusters: rows });
});

// Dettaglio cluster + log di esempio nell'intervallo
app.get('/api/clusters/:id', (req, res) => {
  const end = asInt(req.query.end, Date.now());
  const start = asInt(req.query.start, 0);
  const detail = db.clusterDetail(asInt(req.params.id, -1), start, end, Math.min(asInt(req.query.limit, 20), 100));
  if (!detail) return res.status(404).json({ error: 'Cluster non trovato.' });
  res.json(detail);
});

app.delete('/api/clusters/:id', (req, res) => {
  db.deleteCluster(asInt(req.params.id, -1));
  res.json({ ok: true });
});

app.listen(config.port, () => {
  console.log(`Log Catalog attivo su http://localhost:${config.port}`);
  console.log(`SigNoz: ${config.signozBaseUrl} (API ${config.signozApiVersion})`);
});
