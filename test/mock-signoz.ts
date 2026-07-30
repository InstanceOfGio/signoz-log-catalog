/*
 * A fake SigNoz, so the app can be demoed without a real instance.
 * Serves the three endpoints the client uses — POST /api/v5/query_range,
 * /api/v4/query_range and /api/v2/services — with synthetic, clusterable logs.
 *
 *   npm run mock                                        # fake SigNoz on :4319
 *   SIGNOZ_BASE_URL=http://localhost:4319 npm run dev   # point the app at it
 */
import express, { type Request, type Response } from 'express';

const PORT = Number(process.env.MOCK_PORT || 4319);
const SERVICES = ['bs-food', 'bs-auth', 'bs-orders'];

const app = express();
app.use(express.json({ limit: '5mb' }));

interface MockRow {
  timestamp: number;
  data: Record<string, unknown>;
}

/** A batch of synthetic logs whose variable parts (ids, durations) exercise the clusterer. */
function makeRows(n: number): MockRow[] {
  const now = Date.now();
  const rows: MockRow[] = [];
  for (let i = 0; i < n; i++) {
    const svc = SERVICES[i % SERVICES.length];
    let severity: string;
    let body: string;
    switch (i % 4) {
      case 0:
        severity = 'ERROR';
        body = `Connection to db-${i % 2 ? 'primary' : 'replica'} refused after ${120 + i}ms`;
        break;
      case 1:
        severity = 'WARN';
        body = `slow query took ${200 + i * 3}ms on endpoint /orders?id=${1000 + i}`;
        break;
      case 2:
        severity = 'ERROR';
        body = JSON.stringify({ level: 'error', message: `payment ${5000 + i} declined by gateway` });
        break;
      default:
        severity = 'FATAL';
        body = `OutOfMemory in worker ${i} (heap 512MB)`;
    }
    rows.push({
      timestamp: now - i * 60_000, // spread over the last n minutes
      data: {
        id: `mock-${i}`,
        body,
        severity_text: severity,
        resources_string: { 'service.name': svc },
        attributes_string: { pod: `${svc}-${i % 3}` },
        trace_id: `trace-${i}`,
      },
    });
  }
  return rows;
}

/** Reads the requested page offset from a v5 or v4 query_range body. */
function readOffset(body: any): number {
  const v5 = body?.compositeQuery?.queries?.[0]?.spec?.offset;
  if (typeof v5 === 'number') return v5;
  const v4 = body?.compositeQuery?.builderQueries?.A?.offset;
  return typeof v4 === 'number' ? v4 : 0;
}

// One page of ~40 logs, then empty — enough for the client to ingest and stop paginating.
function queryRange(req: Request, res: Response) {
  const rows = readOffset(req.body) === 0 ? makeRows(40) : [];
  res.json({ status: 'success', data: { result: [{ rows }] } });
}

app.post('/api/v5/query_range', queryRange);
app.post('/api/v4/query_range', queryRange);

app.post('/api/v2/services', (_req: Request, res: Response) => {
  res.json(
    SERVICES.map((serviceName, i) => ({
      serviceName,
      p99: 100 + i * 10,
      avgDuration: 40 + i,
      numCalls: 1000 - i * 10,
      errorRate: i,
    })),
  );
});

app.listen(PORT, () => {
  console.log(`Mock SigNoz running at http://localhost:${PORT}`);
  console.log(`Point the app at it: SIGNOZ_BASE_URL=http://localhost:${PORT} npm run dev`);
});
