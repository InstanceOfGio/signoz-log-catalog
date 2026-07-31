import fs from 'node:fs';
import path from 'node:path';
import express, { type Request, type Response } from 'express';
import config from './lib/config';
import db from './lib/db';
import { environments, environmentFor, sourceFor } from './lib/sources';
import { publicEnvironment, traceUrlFor } from './lib/environments';
import { runFetch } from './lib/ingest';
import { resolveAuth } from './lib/auth';
import { shapeDigest, classifyTrends, baselineWindow } from './lib/insights';
import type { Environment } from './types';

const app = express();

/**
 * Liveness probe, deliberately mounted before the auth middleware and deliberately
 * empty of information: a Kubernetes `httpGet` probe treats anything outside 200–399 as
 * a failure, so a probe against an authenticated endpoint would CrashLoopBackOff a
 * perfectly healthy pod. `/api/health` stays behind auth because it names the SigNoz
 * hosts; this one says only that the process is up.
 */
app.get('/api/livez', (_req: Request, res: Response) => {
  res.json({ ok: true });
});

// Auth goes next: unauthenticated requests are rejected before any body is parsed and
// before a single static file is served. Basic covers browsers, API keys cover scripts.
const auth = resolveAuth(config, db.apiKeys);
if (auth) app.use(auth);

app.use(express.json({ limit: '1mb' }));

// The React UI (frontend/, built with Vite) is served when it has been built; `public/`
// is the dependency-free fallback, so a clone with no frontend build still has a UI.
// In development neither is used: `npm run web:dev` serves the UI and proxies here.
const uiRoots = [path.join(__dirname, '..', 'frontend', 'dist'), path.join(__dirname, '..', 'public')];
for (const root of uiRoots) {
  if (fs.existsSync(root)) app.use(express.static(root));
}

function asInt<F extends number | undefined>(v: unknown, fallback: F): number | F {
  const n = Number(v);
  return Number.isFinite(n) ? Math.floor(n) : fallback;
}

const HOUR_MS = 60 * 60 * 1000;
const MAX_RANGE_HOURS = 24 * 90;

const clampInt = (v: unknown, fallback: number, min: number, max: number): number =>
  Math.min(Math.max(asInt(v, fallback), min), max);

const clampNum = (v: unknown, fallback: number, min: number, max: number): number => {
  const n = Number(v);
  return Math.min(Math.max(Number.isFinite(n) ? n : fallback, min), max);
};

/**
 * Interval for the pre-aggregated endpoints. `?hours=24` is the short form (an agent
 * rarely has epoch ms to hand); explicit start/end still wins when both are given.
 */
function resolveRange(req: Request, defaultHours: number): { start: number; end: number } {
  const end = asInt(req.query.end, Date.now());
  const hours = Number(req.query.hours);
  if (Number.isFinite(hours) && hours > 0) {
    return { start: end - Math.min(hours, MAX_RANGE_HOURS) * HOUR_MS, end };
  }
  return { start: asInt(req.query.start, end - defaultHours * HOUR_MS), end };
}

/** Cluster routes accept a row id or a fingerprint prefix; -1 makes the lookup miss. */
const clusterRef = (raw: string): number => db.resolveClusterRef(raw) ?? -1;

const asString = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

/**
 * The environment a request acts on, or a 400 naming the ones that exist. Guessing an
 * installation would mean querying — or worse, fetching from — the wrong SigNoz.
 */
function requireEnvironment(req: Request, res: Response, requested?: unknown): Environment | null {
  const id = asString(requested ?? req.query.environment);
  const environment = environmentFor(id);
  if (environment) return environment;
  const available = environments().map((e) => e.id);
  res.status(400).json({
    error: available.length
      ? `Unknown environment "${id}". Configured: ${available.join(', ')}.`
      : 'No environment configured. Set SIGNOZ_ENVIRONMENTS (or SIGNOZ_BASE_URL) first.',
    code: available.length ? 'unknown_environment' : 'no_environment',
    environments: available,
  });
  return null;
}

/** Read-only endpoints accept no environment at all, meaning "every one in the catalog". */
const optionalEnvironmentId = (req: Request): string | null => asString(req.query.environment);

/**
 * Deep-link a trace into the SigNoz it was logged in — read from the row, not from
 * whichever environment happens to be configured first. Null when that environment is no
 * longer configured (the catalog outlives config changes).
 */
function linkTrace(environmentId: string, traceId: string | null): string | null {
  const environment = environments().find((e) => e.id === environmentId);
  return environment ? traceUrlFor(environment, traceId) : null;
}

app.get('/api/health', (_req: Request, res: Response) => {
  res.json({
    ok: true,
    logSource: config.logSource,
    environments: environments().map(publicEnvironment),
  });
});

app.get('/api/meta', (_req: Request, res: Response) => {
  const configured = environments();
  const first = configured[0];
  const source = first ? sourceFor(first) : null;
  res.json({
    // `environments` from db.meta() is what the catalog holds; `configured` is what this
    // instance can reach. They differ after a config change, and the UI needs both.
    ...db.meta(),
    configured: configured.map(publicEnvironment),
    stats: db.stats(),
    lastFetch: db.lastFetchRun() || null,
    source: source ? { id: source.id, name: source.name, canListServices: !!source.listServices } : null,
    defaults: {
      environment: first?.id ?? null,
      // Per-environment trace templates: a cluster from staging must deep-link to
      // staging's SigNoz, not to whichever one happens to be first.
      traceUrlTemplates: Object.fromEntries(configured.map((e) => [e.id, e.traceUrlTemplate])),
    },
  });
});

// Service list for the picker: the active source's service enumeration (for SigNoz,
// its APM services endpoint over a short 1h window — enough for the names), unioned
// with the services already in the local catalog. Not every source exposes services:
// those omit the capability and we degrade to local-only, same as if the call fails.
// (Severities are a fixed, known set, handled in the frontend.)
app.get('/api/discover', async (req: Request, res: Response) => {
  const environment = requireEnvironment(req, res);
  if (!environment) return;
  const end = asInt(req.query.end, Date.now());
  const start = asInt(req.query.start, end - 60 * 60 * 1000);
  const source = sourceFor(environment);
  // Local services are scoped to the environment too: staging's service names are not
  // suggestions for a production fetch.
  const localServices = db
    .clustersInRange({ start: 0, end: Date.now(), environment: environment.id, limit: 1000 })
    .map((c) => c.service)
    .filter(Boolean);
  const uniqSorted = (a: string[], b: string[]) => [...new Set([...a, ...b])].filter(Boolean).sort();
  if (!source.listServices) {
    res.json({ environment: environment.id, services: uniqSorted(localServices, []) });
    return;
  }
  try {
    const services = await source.listServices({ start, end });
    res.json({ environment: environment.id, services: uniqSorted(services, localServices) });
  } catch (err: any) {
    res.json({
      environment: environment.id,
      services: uniqSorted(localServices, []),
      warning: err.message || String(err),
    });
  }
});

// Fetch from one environment's SigNoz and ingest into the catalog
app.post('/api/fetch', async (req: Request, res: Response) => {
  try {
    const { environment: envId, start, end, services, excludeSeverities, extraFilter, maxLogs } = req.body || {};
    const environment = requireEnvironment(req, res, envId);
    if (!environment) return;
    const endMs = asInt(end, Date.now());
    const startMs = asInt(start, endMs - 60 * 60 * 1000);
    if (startMs >= endMs) {
      res.status(400).json({ error: 'Range start must be before range end.', code: 'range_invalid' });
      return;
    }

    const summary = await runFetch(environment, {
      start: startMs,
      end: endMs,
      services: Array.isArray(services) ? services.filter(Boolean) : undefined,
      excludeSeverities: Array.isArray(excludeSeverities) ? excludeSeverities : undefined,
      extraFilter: typeof extraFilter === 'string' ? extraFilter : '',
      maxLogs: asInt(maxLogs, undefined),
    });
    res.json({ environment: environment.id, ...summary });
  } catch (err: any) {
    res.status(502).json({ error: err.message || String(err) });
  }
});

// One-shot state of the catalog over an interval: totals, per-severity and per-service
// breakdowns, and the top clusters with a truncated sample each. Replaces the
// clusters-then-N-details round trip a caller would otherwise make.
app.get('/api/digest', (req: Request, res: Response) => {
  const { start, end } = resolveRange(req, 24);
  if (start >= end) {
    res.status(400).json({ error: 'Range start must be before range end.', code: 'range_invalid' });
    return;
  }
  const top = clampInt(req.query.top, 10, 1, 100);
  const maxBody = clampInt(req.query.maxBody, 200, 40, 2000);
  const service = asString(req.query.service);
  const environment = optionalEnvironmentId(req);
  const raw = db.digest({ start, end, environment, service, top, maxBody });
  res.json(
    shapeDigest(raw, {
      start,
      end,
      environment,
      service,
      top,
      maxBody,
      // Each cluster links into its own environment's SigNoz.
      traceUrlFor: (traceId, envId) => linkTrace(envId, traceId),
    }),
  );
});

// What changed: the interval compared with the one immediately before it, split into
// clusters that are new, spiking, or gone. This is the question a report actually asks.
app.get('/api/trends', (req: Request, res: Response) => {
  const { start, end } = resolveRange(req, 24);
  if (start >= end) {
    res.status(400).json({ error: 'Range start must be before range end.', code: 'range_invalid' });
    return;
  }
  const service = asString(req.query.service);
  const environment = optionalEnvironmentId(req);
  const top = clampInt(req.query.top, 10, 1, 100);
  const factor = clampNum(req.query.factor, 2, 1.1, 1000);
  const minDelta = clampInt(req.query.minDelta, 5, 0, 1_000_000);
  const rows = db.trendCounts({ start, end }, baselineWindow(start, end), { environment, service });
  res.json(classifyTrends(rows, { start, end, environment, service, top, factor, minDelta }));
});

// Clusters aggregated over the interval (from the local DB)
app.get('/api/clusters', (req: Request, res: Response) => {
  const end = asInt(req.query.end, Date.now());
  const start = asInt(req.query.start, end - 24 * 60 * 60 * 1000);
  const rows = db.clustersInRange({
    start,
    end,
    environment: optionalEnvironmentId(req),
    severity: asString(req.query.severity),
    service: asString(req.query.service),
    q: asString(req.query.q),
    sort: req.query.sort === 'recent' ? 'recent' : 'count',
    limit: Math.min(asInt(req.query.limit, 500), 1000),
  });
  res.json({ start, end, clusters: rows });
});

// Cluster detail + sample logs within the interval
app.get('/api/clusters/:id', (req: Request, res: Response) => {
  const end = asInt(req.query.end, Date.now());
  const start = asInt(req.query.start, 0);
  const detail = db.clusterDetail(clusterRef(req.params.id), start, end, Math.min(asInt(req.query.limit, 20), 100));
  if (!detail) {
    res.status(404).json({ error: 'Cluster not found.' });
    return;
  }
  res.json(detail);
});

// The single most recent log of a cluster, enriched with a trace deep-link, ready to
// extract and reuse elsewhere. Defaults to all-time (start=0) so "latest" means the
// actual last occurrence; accepts start/end to scope it to an interval like the others.
app.get('/api/clusters/:id/latest', (req: Request, res: Response) => {
  const end = asInt(req.query.end, Date.now());
  const start = asInt(req.query.start, 0);
  const result = db.clusterLatest(clusterRef(req.params.id), start, end);
  if (!result) {
    res.status(404).json({ error: 'Cluster not found.' });
    return;
  }
  const { cluster, latest } = result;
  if (!latest) {
    res.status(404).json({ error: 'No logs for this cluster in the given interval.' });
    return;
  }
  const rawTraceId = latest.attributes ? (latest.attributes as Record<string, unknown>).trace_id : null;
  const traceId = typeof rawTraceId === 'string' ? rawTraceId : null;
  res.json({
    cluster: {
      id: cluster.id,
      fingerprint: cluster.fingerprint,
      template: cluster.template,
      environment: cluster.environment,
      severity: cluster.severity,
      service: cluster.service,
    },
    latest: {
      ts: latest.ts,
      severity: latest.severity,
      service: latest.service,
      body: latest.body,
      attributes: latest.attributes,
      source: latest.source,
      traceId,
      traceUrl: linkTrace(cluster.environment, traceId),
    },
  });
});

app.delete('/api/clusters/:id', (req: Request, res: Response) => {
  db.deleteCluster(clusterRef(req.params.id));
  res.json({ ok: true });
});

app.listen(config.port, () => {
  const configured = environments();
  if (!configured.length) {
    console.warn('⚠  No environment configured — set SIGNOZ_ENVIRONMENTS or SIGNOZ_BASE_URL in .env.');
  }
  for (const env of configured) {
    if (config.logSource === 'signoz' && !env.apiKey) {
      console.warn(`⚠  Environment "${env.id}" has no API key — its requests will fail (401/403).`);
    }
  }
  if (!config.authUser && !db.apiKeys.hasActive()) {
    console.warn('⚠  No auth: set AUTH_USER/AUTH_PASSWORD (or mint an API key) before exposing this beyond localhost.');
  }
  console.log(`cat a log running at http://localhost:${config.port}`);
  console.log(
    configured.length
      ? `Environments: ${configured.map((e) => `${e.id}${e.baseUrl ? ` → ${e.baseUrl}` : ''}`).join(', ')}`
      : 'Environments: (none)',
  );
});
