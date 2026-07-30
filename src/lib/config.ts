import 'dotenv/config';
import { parseEnvironments, FILE_ENVIRONMENT } from './environments';
import type { AppConfig } from '../types';

function num(v: string | undefined, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

const logSource = (process.env.LOG_SOURCE || 'signoz').toLowerCase();

const config: AppConfig = {
  // --- Target environments ---
  // The file source targets nothing, so it is a single fixed environment; SigNoz reads
  // SIGNOZ_ENVIRONMENTS (or the single-environment shorthand). Throws on a declared id
  // with no base URL, before the server starts listening.
  environments:
    logSource === 'file'
      ? [FILE_ENVIRONMENT]
      : parseEnvironments(process.env, {
          apiVersion: process.env.SIGNOZ_API_VERSION || 'auto',
          traceUrl: process.env.SIGNOZ_TRACE_URL || '{base}/trace/{traceId}',
        }),

  // --- SigNoz (single-environment shorthand; environments[] is what code should read) ---
  signozBaseUrl: (process.env.SIGNOZ_BASE_URL || '').replace(/\/+$/, ''),
  signozApiKey: process.env.SIGNOZ_API_KEY || '',
  // 'auto' tries v5 first, then falls back to v4 (older self-hosted installs)
  signozApiVersion: process.env.SIGNOZ_API_VERSION || 'auto',
  requestTimeoutMs: num(process.env.SIGNOZ_TIMEOUT_MS, 30000),
  // Deep-link template to open a trace in SigNoz. {base} and {traceId} are substituted.
  signozTraceUrl: process.env.SIGNOZ_TRACE_URL || '{base}/trace/{traceId}',

  // --- Fetch / pagination ---
  pageSize: num(process.env.PAGE_SIZE, 1000),
  maxLogsPerFetch: num(process.env.MAX_LOGS_PER_FETCH, 20000),

  // --- Clustering ---
  similarityThreshold: num(process.env.SIM_THRESHOLD, 0.72),
  maxBodyChars: num(process.env.MAX_BODY_CHARS, 4000),
  maxStoredBodyChars: num(process.env.MAX_STORED_BODY_CHARS, 20000),
  templateMaxTokens: num(process.env.TEMPLATE_MAX_TOKENS, 80),

  // --- Log source ---
  // Which adapter produces logs. 'signoz' (default) or 'file' (JSONL, see LOG_FILE_PATH).
  logSource,
  logFilePath: process.env.LOG_FILE_PATH || '',

  // --- App ---
  port: num(process.env.PORT, 3199),
  dbPath: process.env.DB_PATH || './data/catalog.db',

  // --- Auth ---
  // HTTP Basic over the whole app. Both empty = no auth (local dev default).
  authUser: process.env.AUTH_USER || '',
  authPassword: process.env.AUTH_PASSWORD || '',
  authRealm: process.env.AUTH_REALM || 'Log Catalog',

  // filled in below (need signozBaseUrl / signozTraceUrl first)
  traceUrlTemplate: '',
  traceUrlFor: () => null,
};

config.traceUrlTemplate = config.signozTraceUrl.replace('{base}', config.signozBaseUrl);

config.traceUrlFor = (traceId) =>
  traceId ? config.traceUrlTemplate.replace('{traceId}', encodeURIComponent(traceId)) : null;

export default config;
