import config from './config';
import type { ApiVersion, SignozResponse, NormalizedLog, FetchLogsParams, FetchLogsResult } from '../types';

/*
 * Client for SigNoz's query_range API (signal: logs).
 *  - v5 (current):  POST /api/v5/query_range  with a textual filter.expression
 *  - v4 (legacy):   POST /api/v4/query_range  with builderQueries + filters.items
 * With SIGNOZ_API_VERSION=auto it tries v5 and, if the endpoint is missing, falls back to v4.
 *
 * Every call names the installation it talks to (SignozTarget), so one process can serve
 * several environments — dev, staging, prod — each with its own URL, key and API version.
 */

/** The installation a call is addressed to. */
export interface SignozTarget {
  baseUrl: string;
  apiKey: string;
  /** 'auto' | 'v5' | 'v4' */
  apiVersion: string;
}

/** Falls back to the single-environment env vars, for callers that have no target. */
export const configTarget = (): SignozTarget => ({
  baseUrl: config.signozBaseUrl,
  apiKey: config.signozApiKey,
  apiVersion: config.signozApiVersion,
});

// Version negotiation is cached per installation: two environments can run different
// SigNoz versions, and one falling back to v4 must not decide it for the others.
const resolvedVersions = new Map<string, ApiVersion>();

const q = (v: unknown): string => `'${String(v).replace(/'/g, '')}'`; // quote values inside the expression

/** Builds the v5 expression, e.g.: service.name IN ('bs-food') AND severity_text NOT IN ('INFO', 'DEBUG', '') */
export function buildExpression({
  services = [],
  excludeSeverities = [],
  extraFilter = '',
}: {
  services?: string[];
  excludeSeverities?: string[];
  extraFilter?: string;
}): string {
  const parts: string[] = [];
  if (services.length) parts.push(`service.name IN (${services.map(q).join(', ')})`);
  if (excludeSeverities.length) parts.push(`severity_text NOT IN (${excludeSeverities.map(q).join(', ')})`);
  if (extraFilter && extraFilter.trim()) parts.push(`(${extraFilter.trim()})`);
  return parts.join(' AND ');
}

interface PageParams {
  start: number;
  end: number;
  services: string[];
  excludeSeverities: string[];
  extraFilter: string;
  offset: number;
  limit: number;
}

export function payloadV5({
  start,
  end,
  expression,
  offset,
  limit,
}: {
  start: number;
  end: number;
  expression: string;
  offset: number;
  limit: number;
}) {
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

export function payloadV4({
  start,
  end,
  services,
  excludeSeverities,
  offset,
  limit,
}: {
  start: number;
  end: number;
  services: string[];
  excludeSeverities: string[];
  offset: number;
  limit: number;
}) {
  const items: unknown[] = [];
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

async function post(url: string, body: unknown, apiKey = config.signozApiKey): Promise<SignozResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.requestTimeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'SIGNOZ-API-KEY': apiKey,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* non-JSON response */
    }
    return { status: res.status, json, text };
  } finally {
    clearTimeout(timer);
  }
}

/** Extracts log rows from any response variant (v5 rows / v4 list). */
export function extractRows(json: any): any[] {
  const found: any[] = [];
  const seen = new Set<object>();
  const walk = (node: any): void => {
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

export function toMs(ts: unknown): number {
  if (ts == null) return Date.now();
  if (typeof ts === 'number') {
    if (ts > 1e17) return Math.floor(ts / 1e6); // ns
    if (ts > 1e14) return Math.floor(ts / 1e3); // µs
    if (ts > 1e12) return ts; // ms
    return ts * 1000; // s
  }
  const asNum = Number(ts);
  if (Number.isFinite(asNum) && String(ts).length >= 10 && !String(ts).includes('-')) return toMs(asNum);
  const parsed = Date.parse(String(ts));
  return Number.isNaN(parsed) ? Date.now() : parsed;
}

/** Normalizes a SigNoz row into { sourceId, ts, severity, service, body, attributes }. */
export function normalizeRow(row: any, fallbackService: string): NormalizedLog {
  const d = row.data || row;
  const attributes: Record<string, unknown> = {
    ...(d.attributes_string || {}),
    ...(d.attributes_number || {}),
    ...(d.attributes_bool || {}),
    ...(typeof d.attributes === 'object' ? d.attributes : {}),
  };
  const resources = { ...(d.resources_string || {}), ...(typeof d.resources === 'object' ? d.resources : {}) };
  const service = resources['service.name'] || d['service.name'] || attributes['service.name'] || fallbackService || '';
  const severity = (d.severity_text ?? d.severityText ?? '').toString().toUpperCase();
  const body = typeof d.body === 'string' ? d.body : JSON.stringify(d.body ?? '');
  if (d.trace_id) attributes.trace_id = d.trace_id;
  if (d.span_id) attributes.span_id = d.span_id;
  return {
    sourceId: d.id || row.id || null,
    ts: toMs(row.timestamp ?? d.timestamp),
    severity,
    service: service as string,
    body,
    attributes,
  };
}

async function fetchPage(
  version: ApiVersion,
  { start, end, services, excludeSeverities, extraFilter, offset, limit }: PageParams,
  target: SignozTarget = configTarget(),
): Promise<SignozResponse> {
  const base = target.baseUrl;
  if (version === 'v5') {
    const expression = buildExpression({ services, excludeSeverities, extraFilter });
    return post(`${base}/api/v5/query_range`, payloadV5({ start, end, expression, offset, limit }), target.apiKey);
  }
  return post(
    `${base}/api/v4/query_range`,
    payloadV4({ start, end, services, excludeSeverities, offset, limit }),
    target.apiKey,
  );
}

function explainError(status: number, body: unknown): string {
  if (status === 401 || status === 403)
    return `SigNoz responded ${status}: missing or invalid API key (SIGNOZ_API_KEY).`;
  if (status === 404 || status === 405) return `SigNoz responded ${status}: endpoint not found (wrong API version?).`;
  const detail = typeof body === 'string' ? body.slice(0, 300) : JSON.stringify(body).slice(0, 300);
  return `SigNoz responded ${status}: ${detail}`;
}

/**
 * Fetches all logs in the interval, paginating, and returns them normalized.
 * onPage(count, total) is optional, for progress reporting.
 */
export async function fetchLogs(
  { start, end, services, excludeSeverities, extraFilter = '', maxLogs, onPage }: FetchLogsParams,
  deps: { fetchPage?: typeof fetchPage } = {},
  target: SignozTarget = configTarget(),
): Promise<FetchLogsResult> {
  const _fetchPage = deps.fetchPage || fetchPage;
  // null/undefined = all services (no filter); an explicit array scopes the query
  const svc: string[] = services == null ? [] : services;
  const exc: string[] = excludeSeverities ?? [];
  const cap = Math.min(maxLogs || config.maxLogsPerFetch, config.maxLogsPerFetch);
  const pageSize = Math.min(config.pageSize, cap);

  const cached = resolvedVersions.get(target.baseUrl);
  let versions: ApiVersion[] =
    target.apiVersion === 'auto' ? (cached ? [cached] : ['v5', 'v4']) : [target.apiVersion as ApiVersion];

  const all: NormalizedLog[] = [];
  let usedVersion: ApiVersion | null = null;

  for (let offset = 0; all.length < cap; offset += pageSize) {
    let page: SignozResponse | null = null;
    let lastError: Error | null = null;

    for (const version of versions) {
      const res = await _fetchPage(
        version,
        {
          start,
          end,
          services: svc,
          excludeSeverities: exc,
          extraFilter,
          offset,
          limit: pageSize,
        },
        target,
      );
      if (res.status >= 200 && res.status < 300) {
        page = res;
        usedVersion = version;
        if (target.apiVersion === 'auto') resolvedVersions.set(target.baseUrl, version);
        versions = [version]; // no more attempts on subsequent pages
        break;
      }
      lastError = new Error(explainError(res.status, res.json || res.text));
      if (res.status !== 404 && res.status !== 405) break; // 401/500 etc: no point retrying with the other version
    }
    if (!page) throw lastError || new Error('No response from SigNoz.');

    const rows = extractRows(page.json).map((r) => normalizeRow(r, svc.length === 1 ? svc[0] : ''));
    all.push(...rows);
    if (onPage) onPage(rows.length, all.length);
    if (rows.length < pageSize) break; // last page
  }

  return {
    logs: all.slice(0, cap),
    apiVersion: usedVersion,
    truncated: all.length >= cap,
    expression: buildExpression({ services: svc, excludeSeverities: exc, extraFilter }),
  };
}

/** Body for SigNoz's APM services endpoint. Timestamps are nanoseconds as strings. */
export function payloadServicesV2({ start, end }: { start: number; end: number }) {
  const toNs = (ms: number): string => String(Math.floor(ms)) + '000000'; // ms → ns, exact (avoids float overflow)
  return { start: toNs(start), end: toNs(end), tags: [] as unknown[] };
}

/** Distinct service names from an /api/v2/services response (array of { serviceName, ... }). */
export function extractServiceNames(json: any): string[] {
  const arr: any[] = Array.isArray(json) ? json : json && Array.isArray(json.data) ? json.data : [];
  const names = arr
    .map((s) => (s && typeof s === 'object' ? s.serviceName : null))
    .filter((s): s is string => typeof s === 'string' && s.trim().length > 0);
  return [...new Set(names.map((s) => s.trim()))].sort();
}

/**
 * Lists the services SigNoz knows about, via its APM services endpoint
 * (POST /api/v2/services) — the same call the SigNoz UI's Services page makes.
 * Throws on a non-2xx response; callers degrade to the local catalog.
 */
export async function fetchServices(
  { start, end }: { start: number; end: number },
  deps: { post?: typeof post } = {},
  target: SignozTarget = configTarget(),
): Promise<string[]> {
  const _post = deps.post || post;
  const res = await _post(`${target.baseUrl}/api/v2/services`, payloadServicesV2({ start, end }), target.apiKey);
  if (res.status < 200 || res.status >= 300) throw new Error(explainError(res.status, res.json || res.text));
  return extractServiceNames(res.json);
}
