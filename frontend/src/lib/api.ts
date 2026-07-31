/**
 * The one place that talks HTTP. Components call these functions and get typed data or
 * an ApiError — they never see a Response, a status code or a query string.
 */

import type {
  ClusterDetail,
  ClustersQuery,
  ClustersResponse,
  Digest,
  Discovery,
  FetchRequest,
  FetchResponse,
  Meta,
  Trends,
} from './types';

/** Shared shape of the two insight endpoints: an interval, optionally narrowed. */
export interface InsightQuery {
  start: number;
  end: number;
  environment?: string;
  service?: string;
  top?: number;
}

/**
 * Errors carry the backend's own message when there is one: "Source non raggiungibile ·
 * timeout dopo 30s" is actionable, "HTTP 502" is not. `code` is the machine-readable
 * discriminator the API sends for the cases the UI reacts to (e.g. range_invalid).
 */
export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

function query(params: Record<string, string | number | undefined | null>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    search.set(key, String(value));
  }
  const qs = search.toString();
  return qs ? `?${qs}` : '';
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      ...init,
      headers: {
        Accept: 'application/json',
        ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
        ...init?.headers,
      },
    });
  } catch (err) {
    // Network-level failure: the server is down or the browser blocked the call. There
    // is no status to report, so 0 stands in for "never reached it".
    throw new ApiError(err instanceof Error ? err.message : String(err), 0);
  }

  const text = await res.text();
  let body: unknown = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
  }

  if (!res.ok) {
    const detail = body as { error?: string; code?: string } | null;
    throw new ApiError(detail?.error || `HTTP ${res.status}`, res.status, detail?.code);
  }
  return body as T;
}

export const api = {
  meta: (): Promise<Meta> => request<Meta>('/api/meta'),

  discover: (environment?: string): Promise<Discovery> => request<Discovery>(`/api/discover${query({ environment })}`),

  clusters: (params: ClustersQuery): Promise<ClustersResponse> =>
    request<ClustersResponse>(`/api/clusters${query({ ...params })}`),

  /** Totals, per-severity and per-service breakdown for the window, in one call. */
  digest: (params: InsightQuery): Promise<Digest> => request<Digest>(`/api/digest${query({ ...params })}`),

  /** The window compared with the one before it: new, spiking, resolved. */
  trends: (params: InsightQuery): Promise<Trends> => request<Trends>(`/api/trends${query({ ...params })}`),

  clusterDetail: (id: number, params: { start: number; end: number; limit?: number }): Promise<ClusterDetail> =>
    request<ClusterDetail>(`/api/clusters/${id}${query({ ...params })}`),

  clusterLatest: (id: number, params: { start: number; end: number }): Promise<unknown> =>
    request<unknown>(`/api/clusters/${id}/latest${query({ ...params })}`),

  deleteCluster: (id: number): Promise<{ ok: true }> =>
    request<{ ok: true }>(`/api/clusters/${id}`, { method: 'DELETE' }),

  fetchLogs: (body: FetchRequest): Promise<FetchResponse> =>
    request<FetchResponse>('/api/fetch', { method: 'POST', body: JSON.stringify(body) }),
};

/** Build a source deep-link for a trace id from the environment's own template. */
export function traceUrl(
  templates: Record<string, string>,
  environment: string | null,
  traceId: string | null,
): string | null {
  if (!traceId) return null;
  const template = environment ? templates[environment] : undefined;
  if (!template) return null;
  return template.replace('{traceId}', encodeURIComponent(traceId));
}
