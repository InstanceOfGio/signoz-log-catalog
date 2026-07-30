import fs from 'node:fs/promises';
import path from 'node:path';
import config from '../config';
import { toMs } from '../signoz';
import type { LogSource, NormalizedLog, FetchLogsParams } from '../../types';

/*
 * FileSource: a log source backed by a local JSONL/NDJSON file (one JSON object
 * per line). It exists mostly to prove the LogSource abstraction generalizes to
 * something with no server and no query language — and to give the app an offline
 * demo mode (no SigNoz instance required).
 *
 * Capabilities vs. SigNoz:
 *  - fetchLogs     ✓ (reads the file, filters in memory)
 *  - listServices  ✓ (a JSONL file CAN be scanned for distinct service names)
 *  - traceUrlFor   ✗ (a file has no UI to deep-link into — omitted, UI degrades)
 */

const CONSUMED = new Set([
  'time',
  'timestamp',
  'ts',
  '@timestamp',
  'level',
  'severity',
  'severity_text',
  'service',
  'service.name',
  'serviceName',
  'body',
  'message',
  'msg',
  'log',
  'id',
]);

/** Maps one parsed JSONL record into a NormalizedLog. Forgiving about field names. */
export function normalizeFileRow(raw: unknown): NormalizedLog {
  if (!raw || typeof raw !== 'object') {
    return { sourceId: null, ts: toMs(null), severity: '', service: '', body: String(raw ?? ''), attributes: {} };
  }
  const rec = raw as Record<string, unknown>;
  const pick = (...keys: string[]): unknown => {
    for (const k of keys) if (rec[k] != null) return rec[k];
    return undefined;
  };
  const bodyRaw = pick('body', 'message', 'msg', 'log');
  const body = typeof bodyRaw === 'string' ? bodyRaw : bodyRaw != null ? JSON.stringify(bodyRaw) : JSON.stringify(rec);
  const attributes: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rec)) if (!CONSUMED.has(k)) attributes[k] = v;
  return {
    sourceId: rec.id != null ? String(rec.id) : null,
    ts: toMs(pick('time', 'timestamp', 'ts', '@timestamp')),
    severity: String(pick('level', 'severity', 'severity_text') ?? '').toUpperCase(),
    service: String(pick('service', 'service.name', 'serviceName') ?? ''),
    body,
    attributes,
  };
}

/** In-memory equivalent of the SigNoz filter: neutral params + extraFilter as a body substring. */
export function filterLogs(logs: NormalizedLog[], params: FetchLogsParams): NormalizedLog[] {
  const { start, end, services, excludeSeverities, extraFilter } = params;
  const svc = services && services.length ? new Set(services) : null;
  const exc = new Set((excludeSeverities ?? []).map((s) => s.toUpperCase()));
  const needle = (extraFilter || '').trim().toLowerCase();
  return logs.filter(
    (l) =>
      l.ts >= start &&
      l.ts <= end &&
      (!svc || svc.has(l.service)) &&
      !exc.has(l.severity) &&
      (!needle || l.body.toLowerCase().includes(needle)),
  );
}

/** Human-readable echo of the applied filter (analogous to SigNoz's expression). */
function describe({ services, excludeSeverities, extraFilter }: FetchLogsParams): string {
  const parts: string[] = [];
  if (services && services.length) parts.push(`service IN (${services.join(', ')})`);
  if (excludeSeverities && excludeSeverities.length) parts.push(`severity NOT IN (${excludeSeverities.join(', ')})`);
  if (extraFilter && extraFilter.trim()) parts.push(`body CONTAINS '${extraFilter.trim()}'`);
  return parts.join(' AND ');
}

async function readAll(filePath: string): Promise<NormalizedLog[]> {
  const text = await fs.readFile(filePath, 'utf8');
  const logs: NormalizedLog[] = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let raw: unknown;
    try {
      raw = JSON.parse(trimmed);
    } catch {
      raw = trimmed; // tolerate a plain-text line
    }
    logs.push(normalizeFileRow(raw));
  }
  return logs;
}

export function createFileSource(filePath: string): LogSource {
  if (!filePath) throw new Error('LOG_SOURCE=file requires LOG_FILE_PATH to point at a JSONL file.');
  return {
    id: 'file',
    name: `JSONL file (${path.basename(filePath)})`,

    async fetchLogs(params: FetchLogsParams) {
      const all = await readAll(filePath);
      const filtered = filterLogs(all, params).sort((a, b) => b.ts - a.ts);
      const cap = Math.min(params.maxLogs || config.maxLogsPerFetch, config.maxLogsPerFetch);
      const logs = filtered.slice(0, cap);
      if (params.onPage) params.onPage(logs.length, logs.length);
      return { logs, apiVersion: null, truncated: filtered.length > cap, expression: describe(params) };
    },

    async listServices() {
      const all = await readAll(filePath);
      return [...new Set(all.map((l) => l.service).filter(Boolean))].sort();
    },
    // no traceUrlFor: a file has no backing UI to open a trace in
  };
}
