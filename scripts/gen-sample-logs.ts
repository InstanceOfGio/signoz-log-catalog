/*
 * Generates a sample JSONL log file for the 'file' source, so the app can be
 * demoed offline (no SigNoz needed):
 *
 *   npm run sample                     # writes ./data/sample.jsonl
 *   LOG_SOURCE=file LOG_FILE_PATH=./data/sample.jsonl npm run dev
 *
 * Timestamps span the last hour so the default fetch window catches them.
 * Output path: argv[2] | LOG_FILE_PATH | ./data/sample.jsonl
 */
import fs from 'node:fs';
import path from 'node:path';

const OUT = process.argv[2] || process.env.LOG_FILE_PATH || './data/sample.jsonl';
const COUNT = Number(process.argv[3]) || 60;
const now = Date.now();
const HOUR = 60 * 60 * 1000;

const uuid = (i: number) =>
  `${(1000 + i).toString(16)}0e8400-e29b-41d4-a716-4466554400${(i % 100).toString().padStart(2, '0')}`;

const templates: Array<{ service: string; level: string; trace: boolean; make: (i: number) => string }> = [
  {
    service: 'bs-food',
    level: 'error',
    trace: true,
    make: (i) => `Error writing audit log for correlation: ${uuid(i)}`,
  },
  { service: 'bs-food', level: 'error', trace: false, make: (i) => `Order ${1000 + i} shipped to user ${200 + i}` },
  {
    service: 'bs-auth',
    level: 'warn',
    trace: false,
    make: (i) => `Token for account acct-${i} expired after ${100 + i}ms`,
  },
  {
    service: 'bs-gateway',
    level: 'error',
    trace: true,
    make: (i) => `Connection refused to db-${i % 3} at 10.0.0.${i % 5}`,
  },
  { service: 'bs-gateway', level: 'info', trace: false, make: (i) => `Request handled in ${20 + (i % 40)}ms` },
];

const lines: string[] = [];
for (let i = 0; i < COUNT; i++) {
  const t = templates[i % templates.length];
  const ts = now - Math.floor((i / COUNT) * HOUR) - Math.floor(Math.random() * 1000);
  const rec: Record<string, unknown> = {
    id: `sample-${i}`,
    time: new Date(ts).toISOString(),
    level: t.level,
    service: t.service,
    message: t.make(i),
  };
  if (t.trace) rec.trace_id = uuid(i).replace(/-/g, '').slice(0, 32);
  lines.push(JSON.stringify(rec));
}

fs.mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true });
fs.writeFileSync(OUT, lines.join('\n') + '\n');
console.log(`Wrote ${lines.length} sample logs to ${OUT}`);
console.log(`Run:  LOG_SOURCE=file LOG_FILE_PATH=${OUT} npm run dev`);
