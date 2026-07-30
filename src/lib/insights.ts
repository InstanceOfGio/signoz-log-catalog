/**
 * Pre-aggregated views over the catalog, shaped for callers that pay per token — an LLM
 * agent, or a report. Two design rules drive everything here:
 *
 *  - one request, one answer: no "list then fetch each" round trips;
 *  - never truncate silently — every cut is reported, so a caller can tell the
 *    difference between "that is all there is" and "that is all you were shown".
 *
 * Only shaping and classification live here; the SQL is in db.ts. That split keeps this
 * module pure and directly testable.
 */
import type {
  DigestRaw,
  Digest,
  DigestCluster,
  DigestQuery,
  ReportRange,
  TrendCountRow,
  TrendItem,
  Trends,
  TrendsQuery,
} from '../types';

const HOUR_MS = 60 * 60 * 1000;

/** ISO 8601, to the second. Epoch ms stay in the payload too — this is the readable half. */
export function iso(ms: number | null): string | null {
  return ms === null || !Number.isFinite(ms) ? null : new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export function range(start: number, end: number): ReportRange {
  return {
    start,
    end,
    from: iso(start) as string,
    to: iso(end) as string,
    hours: Math.round(((end - start) / HOUR_MS) * 100) / 100,
  };
}

/** Rounded to 3 decimals: enough to rank, short enough not to bloat the payload. */
const share = (count: number, total: number): number => (total > 0 ? Math.round((count / total) * 1000) / 1000 : 0);

export interface ShapeDigestOptions extends DigestQuery {
  /**
   * Turns a trace id into a deep link. Takes the cluster's environment as well: a digest
   * can span installations, and each trace belongs to the one it was logged in.
   */
  traceUrlFor?: (traceId: string | null, environment: string) => string | null;
}

// `top` is honoured by the SQL, so the shaping layer reads the row count it actually got.
export function shapeDigest(raw: DigestRaw, { start, end, traceUrlFor }: ShapeDigestOptions): Digest {
  const bySeverity: Record<string, number> = {};
  for (const row of raw.bySeverity) bySeverity[row.severity || '(none)'] = row.logs;

  const clusters: DigestCluster[] = raw.top.map((r) => ({
    id: r.id,
    fingerprint: r.fingerprint,
    environment: r.environment,
    severity: r.severity,
    service: r.service,
    count: r.inRange,
    share: share(r.inRange, raw.logs),
    total: r.total,
    firstSeen: iso(r.firstInRange),
    lastSeen: iso(r.lastInRange),
    template: r.template,
    sample: r.sample,
    traceUrl: traceUrlFor ? traceUrlFor(r.lastTraceId, r.environment) : null,
  }));

  return {
    range: range(start, end),
    totals: { logs: raw.logs, clusters: raw.clusters, bySeverity },
    services: raw.services,
    top: clusters,
    truncated: { clusters: raw.clusters > clusters.length, shown: clusters.length, total: raw.clusters },
  };
}

/**
 * The window immediately before [start, end], of the same length. `start - 1` keeps a log
 * landing exactly on `start` in the current window only, never counted twice.
 */
export function baselineWindow(start: number, end: number): { start: number; end: number } {
  const span = end - start;
  return { start: start - span, end: start - 1 };
}

const item = (r: TrendCountRow, extra: Partial<TrendItem> = {}): TrendItem => ({
  id: r.id,
  fingerprint: r.fingerprint,
  template: r.template,
  environment: r.environment,
  severity: r.severity,
  service: r.service,
  count: r.current,
  baselineCount: r.baseline,
  ...extra,
});

const byCountDesc = (a: TrendItem, b: TrendItem) => b.count - a.count || b.baselineCount - a.baselineCount;

/**
 * Sort into what changed, and cap each bucket. `factor` and `minDelta` both have to be
 * met for a spike: a factor alone promotes 1 → 3 occurrences, which is noise, and a delta
 * alone flags anything already high-volume.
 */
export function classifyTrends(
  rows: TrendCountRow[],
  { start, end, top = 10, factor = 2, minDelta = 5 }: TrendsQuery,
): Trends {
  const fresh: TrendItem[] = [];
  const spiking: TrendItem[] = [];
  const resolved: TrendItem[] = [];
  let stable = 0;

  for (const r of rows) {
    if (r.current > 0 && r.baseline === 0) {
      fresh.push(item(r));
    } else if (r.current === 0 && r.baseline > 0) {
      resolved.push(item(r, { count: 0 }));
    } else if (r.current >= r.baseline * factor && r.current - r.baseline >= minDelta) {
      spiking.push(item(r, { factor: Math.round((r.current / r.baseline) * 100) / 100 }));
    } else {
      stable += 1;
    }
  }

  const cut = (list: TrendItem[]) => list.sort(byCountDesc).slice(0, top);
  const resolvedSorted = resolved.sort((a, b) => b.baselineCount - a.baselineCount);

  return {
    current: range(start, end),
    baseline: (({ start: bs, end: be }) => range(bs, be))(baselineWindow(start, end)),
    new: cut(fresh),
    spiking: cut(spiking),
    resolved: resolvedSorted.slice(0, top),
    stable,
    truncated: { new: fresh.length > top, spiking: spiking.length > top, resolved: resolved.length > top },
    thresholds: { factor, minDelta },
  };
}
