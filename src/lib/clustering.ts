import crypto from 'node:crypto';
import config from './config';
import type { LogForClustering } from '../types';

/*
 * Matching strategy (in order):
 *
 * 1. EXTRACTION  — if the body is JSON, use the most likely "message" field
 *                  (message, msg, error, err.message, ...) instead of the whole blob.
 * 2. MASKING     — variable parts (uuid, numbers, timestamps, ip, hex, base64,
 *                  durations, query strings) are replaced with ‹...› placeholders.
 *                  Two logs identical except for ids/values yield the same template.
 * 3. FINGERPRINT — sha1(environment | severity | service | template). Exact O(1) match.
 * 4. FUZZY MERGE — if the fingerprint is new, the template is compared token by
 *                  token with existing clusters (same environment+severity+service,
 *                  similar length). If positional similarity ≥ threshold, the log merges
 *                  into the cluster and divergent tokens become ‹*› (Drain-style).
 */

// The db module's public API — the Clusterer is given one via its constructor.
type Db = typeof import('./db').default;

const MESSAGE_KEYS = [
  'message',
  'msg',
  'error',
  'err',
  'error_message',
  'errorMessage',
  'exception',
  'reason',
  'detail',
  'details',
  'description',
  'log',
  'event',
];

/** If the body is JSON, extracts the most significant "message" text. */
export function extractMessage(body: string): string {
  const trimmed = body.trim();
  if (!(trimmed.startsWith('{') && trimmed.endsWith('}'))) return body;
  let obj: unknown;
  try {
    obj = JSON.parse(trimmed);
  } catch {
    return body;
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return body;

  const parts: string[] = [];
  const visit = (o: Record<string, any>, depth: number): void => {
    if (parts.length >= 3 || depth > 2 || !o || typeof o !== 'object') return;
    for (const key of MESSAGE_KEYS) {
      const v = o[key];
      if (typeof v === 'string' && v.trim()) parts.push(v.trim());
      else if (v && typeof v === 'object') visit(v, depth + 1);
      if (parts.length >= 3) return;
    }
    // stack trace: only the first line is useful for the template
    if (typeof o.stack === 'string' && o.stack.trim()) {
      parts.push(o.stack.trim().split('\n', 1)[0]);
    }
  };
  visit(obj as Record<string, any>, 0);

  if (parts.length) return [...new Set(parts)].join(' — ');
  // JSON with no message field: use the keys as the log's "shape"
  const keys = Object.keys(obj as Record<string, unknown>)
    .sort()
    .slice(0, 25);
  return `json{${keys.join(',')}}`;
}

// Order matters: from the most specific pattern to the most generic.
const MASKS: Array<[RegExp, string]> = [
  // ISO / common timestamps
  [/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?/g, '‹ts›'],
  [/\b\d{2}[/-]\d{2}[/-]\d{4}\b/g, '‹ts›'],
  [/\b\d{2}:\d{2}:\d{2}(?:[.,]\d+)?\b/g, '‹ts›'],
  // uuid
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '‹uuid›'],
  // email
  [/\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g, '‹email›'],
  // ip(:port)
  [/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}(?::\d+)?\b/g, '‹ip›'],
  // URL query strings (the path stays: it distinguishes endpoints)
  [/\?[^\s"'\]},]+/g, '?‹qs›'],
  // long hex (trace id, hash, objects)
  [/\b[0-9a-f]{12,}\b/gi, '‹hex›'],
  [/\b0x[0-9a-f]+\b/gi, '‹hex›'],
  // long base64-like tokens
  [/\b[A-Za-z0-9+/]{28,}={0,2}\b/g, '‹b64›'],
  // durations: 154ms, 2.5s, 300µs...
  [/\b\d+(?:\.\d+)?\s?(?:ms|µs|us|ns|sec|s)\b/g, '‹dur›'],
  // remaining numbers
  [/\b\d+(?:\.\d+)?\b/g, '‹num›'],
];

/** Normalizes the log text into a template with placeholders. */
export function normalize(body: unknown): string[] {
  let text = extractMessage(String(body ?? '').slice(0, config.maxBodyChars));
  for (const [re, placeholder] of MASKS) text = text.replace(re, placeholder);
  text = text.replace(/\s+/g, ' ').trim();
  const tokens = text.split(' ').slice(0, config.templateMaxTokens);
  return tokens;
}

/**
 * The environment id catalogs created before multi-environment support are migrated to.
 * Its fingerprint namespace is empty, so hashes computed then still match today and an
 * upgrade does not fork every cluster in two.
 */
export const LEGACY_ENVIRONMENT = 'default';

/** '' for the legacy environment, the id itself otherwise. See LEGACY_ENVIRONMENT. */
export const fingerprintNamespace = (environment: string): string =>
  environment === LEGACY_ENVIRONMENT ? '' : environment;

/**
 * Identity of a cluster. The environment namespace comes first, so the same error text
 * in prod and in staging hashes differently and keeps separate counts — which is the
 * point of targeting several installations from one catalog.
 */
export function fingerprint(severity: string, service: string, tokens: string[], namespace = ''): string {
  const scope = namespace ? `${namespace}|` : '';
  return crypto
    .createHash('sha1')
    .update(`${scope}${severity}|${service}|${tokens.join(' ')}`)
    .digest('hex');
}

const isPlaceholder = (t: string): boolean => t.startsWith('‹') && t.endsWith('›');

/**
 * Positional similarity between two token lists (Drain-style).
 * Any two placeholders count as a match.
 */
export function similarity(a: string[], b: string[]): number {
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 1;
  if (Math.abs(a.length - b.length) / maxLen > 0.3) return 0;
  const n = Math.min(a.length, b.length);
  let same = 0;
  for (let i = 0; i < n; i++) {
    if (a[i] === b[i] || (isPlaceholder(a[i]) && isPlaceholder(b[i]))) same++;
  }
  return same / maxLen;
}

/** Merges two templates: divergent tokens become ‹*›. */
export function mergeTemplates(a: string[], b: string[]): string[] {
  const n = Math.max(a.length, b.length);
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    const ta = a[i];
    const tb = b[i];
    if (ta === undefined || tb === undefined) {
      out.push('‹*›');
    } else if (ta === tb) {
      out.push(ta);
    } else if (isPlaceholder(ta) && isPlaceholder(tb)) {
      out.push(ta === tb ? ta : '‹*›');
    } else {
      out.push('‹*›');
    }
  }
  return out;
}

interface CachedCluster {
  id: number;
  environment: string;
  severity: string;
  service: string;
  tokens: string[];
}

/**
 * Clustering engine with an in-memory cache, backed by the DB.
 */
export class Clusterer {
  private db: Db;
  private byFingerprint = new Map<string, number>(); // fingerprint -> clusterId
  private clusters = new Map<number, CachedCluster>(); // clusterId -> cached cluster

  constructor(db: Db) {
    this.db = db;
    for (const row of db.allClustersForCache()) {
      this.clusters.set(row.id, {
        id: row.id,
        environment: row.environment,
        severity: row.severity,
        service: row.service,
        tokens: row.template.split(' '),
      });
    }
    for (const row of db.allFingerprints()) {
      this.byFingerprint.set(row.fingerprint, row.cluster_id);
    }
  }

  /** Returns the cluster id for a log (creating or merging it as needed). */
  resolve({ environment, severity, service, body, ts }: LogForClustering): number {
    const tokens = normalize(body);
    const fp = fingerprint(severity, service, tokens, fingerprintNamespace(environment));

    // 1) exact match
    const exact = this.byFingerprint.get(fp);
    if (exact !== undefined) return exact;

    // 2) fuzzy match against clusters from the same environment with the same
    //    severity+service. Crossing environments here would merge a staging error into a
    //    production cluster and quietly corrupt both counts.
    let best: CachedCluster | null = null;
    let bestSim = 0;
    for (const c of this.clusters.values()) {
      if (c.environment !== environment || c.severity !== severity || c.service !== service) continue;
      const sim = similarity(tokens, c.tokens);
      if (sim > bestSim) {
        bestSim = sim;
        best = c;
      }
    }

    if (best && bestSim >= config.similarityThreshold) {
      const merged = mergeTemplates(best.tokens, tokens);
      if (merged.join(' ') !== best.tokens.join(' ')) {
        best.tokens = merged;
        this.db.updateClusterTemplate(best.id, merged.join(' '));
      }
      this.db.addFingerprint(fp, best.id);
      this.byFingerprint.set(fp, best.id);
      return best.id;
    }

    // 3) new cluster
    const template = tokens.join(' ');
    const id = this.db.insertCluster({ fingerprint: fp, template, environment, severity, service, ts });
    this.clusters.set(id, { id, environment, severity, service, tokens });
    this.byFingerprint.set(fp, id);
    return id;
  }
}
