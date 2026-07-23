'use strict';
const config = require('./config');

/*
 * Client per l'API query_range di SigNoz (segnale: logs).
 *  - v5 (attuale):  POST /api/v5/query_range  con filter.expression testuale
 *  - v4 (legacy):   POST /api/v4/query_range  con builderQueries + filters.items
 * Con SIGNOZ_API_VERSION=auto prova v5 e, se l'endpoint non esiste, ripiega su v4.
 */

let resolvedVersion = null; // cache dopo il primo giro in modalità 'auto'

const q = (v) => `'${String(v).replace(/'/g, '')}'`; // quoting valori nell'expression

/** Costruisce l'expression v5, es: service.name IN ('bs-food') AND severity_text NOT IN ('INFO', 'DEBUG', '') */
function buildExpression({ services = [], excludeSeverities = [], extraFilter = '' }) {
  const parts = [];
  if (services.length) parts.push(`service.name IN (${services.map(q).join(', ')})`);
  if (excludeSeverities.length) parts.push(`severity_text NOT IN (${excludeSeverities.map(q).join(', ')})`);
  if (extraFilter && extraFilter.trim()) parts.push(`(${extraFilter.trim()})`);
  return parts.join(' AND ');
}

function payloadV5({ start, end, expression, offset, limit }) {
  return {
    start,
    end,
    requestType: 'raw',
    variables: {},
    compositeQuery: {
      queries: [
        {
          type: 'builder_query',
          spec: {
            name: 'A',
            signal: 'logs',
            filter: { expression },
            order: [
              { key: { name: 'timestamp' }, direction: 'desc' },
              { key: { name: 'id' }, direction: 'desc' },
            ],
            offset,
            limit,
            disabled: false,
          },
        },
      ],
    },
  };
}

function payloadV4({ start, end, services, excludeSeverities, offset, limit }) {
  const items = [];
  if (excludeSeverities.length) {
    items.push({
      key: { key: 'severity_text', dataType: 'string', type: '', isColumn: true },
      op: 'nin',
      value: excludeSeverities,
    });
  }
  if (services.length) {
    items.push({
      key: { key: 'service.name', dataType: 'string', type: 'resource', isColumn: false },
      op: 'in',
      value: services,
    });
  }
  return {
    start,
    end,
    step: 60,
    variables: {},
    compositeQuery: {
      queryType: 'builder',
      panelType: 'list',
      builderQueries: {
        A: {
          dataSource: 'logs',
          queryName: 'A',
          aggregateOperator: 'noop',
          expression: 'A',
          disabled: false,
          filters: { op: 'AND', items },
          orderBy: [
            { columnName: 'timestamp', order: 'desc' },
            { columnName: 'id', order: 'desc' },
          ],
          offset,
          limit,
          pageSize: limit,
          groupBy: [],
          having: [],
        },
      },
    },
  };
}

async function post(url, body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.requestTimeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'SIGNOZ-API-KEY': config.signozApiKey,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* risposta non JSON */ }
    return { status: res.status, json, text };
  } finally {
    clearTimeout(timer);
  }
}

/** Estrae le righe di log da qualunque variante di risposta (v5 rows / v4 list). */
function extractRows(json) {
  const found = [];
  const seen = new Set();
  const walk = (node) => {
    if (!node || typeof node !== 'object' || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    for (const key of ['rows', 'list']) {
      const arr = node[key];
      if (Array.isArray(arr)) {
        for (const item of arr) {
          if (item && typeof item === 'object' && ('data' in item || 'timestamp' in item)) found.push(item);
        }
      }
    }
    for (const value of Object.values(node)) walk(value);
  };
  walk(json);
  return found;
}

function toMs(ts) {
  if (ts == null) return Date.now();
  if (typeof ts === 'number') {
    if (ts > 1e17) return Math.floor(ts / 1e6); // ns
    if (ts > 1e14) return Math.floor(ts / 1e3); // µs
    if (ts > 1e12) return ts;                   // ms
    return ts * 1000;                           // s
  }
  const asNum = Number(ts);
  if (Number.isFinite(asNum) && String(ts).length >= 10 && !String(ts).includes('-')) return toMs(asNum);
  const parsed = Date.parse(ts);
  return Number.isNaN(parsed) ? Date.now() : parsed;
}

/** Normalizza una riga SigNoz in { signozId, ts, severity, service, body, attributes }. */
function normalizeRow(row, fallbackService) {
  const d = row.data || row;
  const attributes = {
    ...(d.attributes_string || {}),
    ...(d.attributes_number || {}),
    ...(d.attributes_bool || {}),
    ...(typeof d.attributes === 'object' ? d.attributes : {}),
  };
  const resources = { ...(d.resources_string || {}), ...(typeof d.resources === 'object' ? d.resources : {}) };
  const service =
    resources['service.name'] || d['service.name'] || attributes['service.name'] || fallbackService || '';
  const severity = (d.severity_text ?? d.severityText ?? '').toString().toUpperCase();
  const body = typeof d.body === 'string' ? d.body : JSON.stringify(d.body ?? '');
  if (d.trace_id) attributes.trace_id = d.trace_id;
  if (d.span_id) attributes.span_id = d.span_id;
  return {
    signozId: d.id || row.id || null,
    ts: toMs(row.timestamp ?? d.timestamp),
    severity,
    service,
    body,
    attributes,
  };
}

async function fetchPage(version, { start, end, services, excludeSeverities, extraFilter, offset, limit }) {
  const base = config.signozBaseUrl;
  if (version === 'v5') {
    const expression = buildExpression({ services, excludeSeverities, extraFilter });
    return post(`${base}/api/v5/query_range`, payloadV5({ start, end, expression, offset, limit }));
  }
  return post(`${base}/api/v4/query_range`, payloadV4({ start, end, services, excludeSeverities, offset, limit }));
}

function explainError(status, body) {
  if (status === 401 || status === 403) return `SigNoz ha risposto ${status}: API key mancante o non valida (SIGNOZ_API_KEY).`;
  if (status === 404 || status === 405) return `SigNoz ha risposto ${status}: endpoint non trovato (versione API sbagliata?).`;
  const detail = typeof body === 'string' ? body.slice(0, 300) : JSON.stringify(body).slice(0, 300);
  return `SigNoz ha risposto ${status}: ${detail}`;
}

/**
 * Scarica tutti i log nell'intervallo, paginando, e li restituisce normalizzati.
 * onPage(count, total) opzionale per progress.
 */
async function fetchLogs({ start, end, services, excludeSeverities, extraFilter = '', maxLogs, onPage }, deps = {}) {
  const _fetchPage = deps.fetchPage || fetchPage;
  services = services?.length ? services : config.defaultServices;
  excludeSeverities = excludeSeverities ?? config.defaultExcludeSeverities;
  maxLogs = Math.min(maxLogs || config.maxLogsPerFetch, config.maxLogsPerFetch);
  const pageSize = Math.min(config.pageSize, maxLogs);

  let versions =
    config.signozApiVersion === 'auto'
      ? (resolvedVersion ? [resolvedVersion] : ['v5', 'v4'])
      : [config.signozApiVersion];

  const all = [];
  let usedVersion = null;

  for (let offset = 0; all.length < maxLogs; offset += pageSize) {
    let page = null;
    let lastError = null;

    for (const version of versions) {
      const res = await _fetchPage(version, { start, end, services, excludeSeverities, extraFilter, offset, limit: pageSize });
      if (res.status >= 200 && res.status < 300) {
        page = res;
        usedVersion = version;
        if (config.signozApiVersion === 'auto') resolvedVersion = version;
        versions = [version]; // dalle pagine successive niente più tentativi
        break;
      }
      lastError = new Error(explainError(res.status, res.json || res.text));
      if (res.status !== 404 && res.status !== 405) break; // 401/500 ecc: inutile ritentare con l'altra versione
    }
    if (!page) throw lastError || new Error('Nessuna risposta da SigNoz.');

    const rows = extractRows(page.json).map((r) => normalizeRow(r, services.length === 1 ? services[0] : ''));
    all.push(...rows);
    if (onPage) onPage(rows.length, all.length);
    if (rows.length < pageSize) break; // ultima pagina
  }

  return {
    logs: all.slice(0, maxLogs),
    apiVersion: usedVersion,
    truncated: all.length >= maxLogs,
    expression: buildExpression({ services, excludeSeverities, extraFilter }),
  };
}

module.exports = { fetchLogs, buildExpression, extractRows, normalizeRow, toMs, payloadV5, payloadV4 };
