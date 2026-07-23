'use strict';
require('dotenv').config();

function list(v, fallback) {
  if (v === undefined || v === null) return fallback;
  return String(v).split(',').map((s) => s.trim());
}

function num(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

const config = {
  // --- SigNoz ---
  signozBaseUrl: (process.env.SIGNOZ_BASE_URL || 'https://monitoring-prod.bssafe.click').replace(/\/+$/, ''),
  signozApiKey: process.env.SIGNOZ_API_KEY || '',
  // 'auto' prova prima v5, poi ripiega su v4 (istanze self-hosted più vecchie)
  signozApiVersion: process.env.SIGNOZ_API_VERSION || 'auto',
  requestTimeoutMs: num(process.env.SIGNOZ_TIMEOUT_MS, 30000),

  // --- Query di default ---
  defaultServices: list(process.env.DEFAULT_SERVICES, ['bs-food']),
  // '' (stringa vuota) è voluto: esclude anche i log senza severity
  defaultExcludeSeverities: list(process.env.DEFAULT_EXCLUDE_SEVERITIES, ['INFO', 'DEBUG', '']),

  // --- Fetch / paginazione ---
  pageSize: num(process.env.PAGE_SIZE, 1000),
  maxLogsPerFetch: num(process.env.MAX_LOGS_PER_FETCH, 20000),

  // --- Clustering ---
  similarityThreshold: num(process.env.SIM_THRESHOLD, 0.72),
  maxBodyChars: num(process.env.MAX_BODY_CHARS, 4000),      // char analizzati per il template
  maxStoredBodyChars: num(process.env.MAX_STORED_BODY_CHARS, 20000), // char salvati a DB
  templateMaxTokens: num(process.env.TEMPLATE_MAX_TOKENS, 80),

  // --- App ---
  port: num(process.env.PORT, 3199),
  dbPath: process.env.DB_PATH || './data/catalog.db',
};

module.exports = config;
