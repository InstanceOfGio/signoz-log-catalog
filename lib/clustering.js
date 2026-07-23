'use strict';
const crypto = require('crypto');
const config = require('./config');

/*
 * Strategia di matching (in ordine):
 *
 * 1. ESTRAZIONE  — se il body è JSON si usa il campo "messaggio" più probabile
 *                  (message, msg, error, err.message, ...) invece dell'intero blob.
 * 2. MASKING     — le parti variabili (uuid, numeri, timestamp, ip, hex, base64,
 *                  durate, query string) vengono sostituite con placeholder ‹...›.
 *                  Due log identici a meno di id/valori producono lo stesso template.
 * 3. FINGERPRINT — sha1(severity | service | template). Match esatto O(1).
 * 4. FUZZY MERGE — se il fingerprint è nuovo, si confronta il template token per
 *                  token con i cluster esistenti (stessa severity+service, lunghezza
 *                  simile). Se la similarità posizionale ≥ soglia, il log confluisce
 *                  nel cluster e i token divergenti diventano ‹*› (stile Drain).
 */

const MESSAGE_KEYS = [
  'message', 'msg', 'error', 'err', 'error_message', 'errorMessage',
  'exception', 'reason', 'detail', 'details', 'description', 'log', 'event',
];

/** Se il body è JSON, estrae il testo "messaggio" più significativo. */
function extractMessage(body) {
  const trimmed = body.trim();
  if (!(trimmed.startsWith('{') && trimmed.endsWith('}'))) return body;
  let obj;
  try {
    obj = JSON.parse(trimmed);
  } catch {
    return body;
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return body;

  const parts = [];
  const visit = (o, depth) => {
    if (parts.length >= 3 || depth > 2 || !o || typeof o !== 'object') return;
    for (const key of MESSAGE_KEYS) {
      const v = o[key];
      if (typeof v === 'string' && v.trim()) parts.push(v.trim());
      else if (v && typeof v === 'object') visit(v, depth + 1);
      if (parts.length >= 3) return;
    }
    // stack trace: solo la prima riga è utile per il template
    if (typeof o.stack === 'string' && o.stack.trim()) {
      parts.push(o.stack.trim().split('\n', 1)[0]);
    }
  };
  visit(obj, 0);

  if (parts.length) return [...new Set(parts)].join(' — ');
  // JSON senza campo messaggio: si usano le chiavi come "forma" del log
  const keys = Object.keys(obj).sort().slice(0, 25);
  return `json{${keys.join(',')}}`;
}

// L'ordine conta: dal pattern più specifico al più generico.
const MASKS = [
  // timestamp ISO / comuni
  [/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?/g, '‹ts›'],
  [/\b\d{2}[\/-]\d{2}[\/-]\d{4}\b/g, '‹ts›'],
  [/\b\d{2}:\d{2}:\d{2}(?:[.,]\d+)?\b/g, '‹ts›'],
  // uuid
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '‹uuid›'],
  // email
  [/\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g, '‹email›'],
  // ip(:porta)
  [/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}(?::\d+)?\b/g, '‹ip›'],
  // query string negli URL (il path resta: distingue gli endpoint)
  [/\?[^\s"'\]},]+/g, '?‹qs›'],
  // hex lunghi (trace id, hash, oggetti)
  [/\b[0-9a-f]{12,}\b/gi, '‹hex›'],
  [/\b0x[0-9a-f]+\b/gi, '‹hex›'],
  // token base64-like lunghi
  [/\b[A-Za-z0-9+/]{28,}={0,2}\b/g, '‹b64›'],
  // durate: 154ms, 2.5s, 300µs...
  [/\b\d+(?:\.\d+)?\s?(?:ms|µs|us|ns|sec|s)\b/g, '‹dur›'],
  // numeri rimanenti
  [/\b\d+(?:\.\d+)?\b/g, '‹num›'],
];

/** Normalizza il testo del log in un template con placeholder. */
function normalize(body) {
  let text = extractMessage(String(body ?? '').slice(0, config.maxBodyChars));
  for (const [re, placeholder] of MASKS) text = text.replace(re, placeholder);
  text = text.replace(/\s+/g, ' ').trim();
  const tokens = text.split(' ').slice(0, config.templateMaxTokens);
  return tokens;
}

function fingerprint(severity, service, tokens) {
  return crypto
    .createHash('sha1')
    .update(`${severity}|${service}|${tokens.join(' ')}`)
    .digest('hex');
}

const isPlaceholder = (t) => t.startsWith('‹') && t.endsWith('›');

/**
 * Similarità posizionale tra due liste di token (stile Drain).
 * Due placeholder qualunque contano come match.
 */
function similarity(a, b) {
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

/** Fonde due template: i token divergenti diventano ‹*›. */
function mergeTemplates(a, b) {
  const n = Math.max(a.length, b.length);
  const out = [];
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

/**
 * Motore di clustering con cache in memoria, agganciato al DB.
 * db: modulo lib/db.js
 */
class Clusterer {
  constructor(db) {
    this.db = db;
    this.byFingerprint = new Map(); // fingerprint -> clusterId
    this.clusters = new Map(); // clusterId -> { id, severity, service, tokens }
    for (const row of db.allClustersForCache()) {
      this.clusters.set(row.id, {
        id: row.id,
        severity: row.severity,
        service: row.service,
        tokens: row.template.split(' '),
      });
    }
    for (const row of db.allFingerprints()) {
      this.byFingerprint.set(row.fingerprint, row.cluster_id);
    }
  }

  /**
   * Restituisce l'id del cluster per un log (creandolo o fondendolo se serve).
   */
  resolve({ severity, service, body, ts }) {
    const tokens = normalize(body);
    const fp = fingerprint(severity, service, tokens);

    // 1) match esatto
    const exact = this.byFingerprint.get(fp);
    if (exact !== undefined) return exact;

    // 2) match fuzzy sui cluster con stessa severity+service
    let best = null;
    let bestSim = 0;
    for (const c of this.clusters.values()) {
      if (c.severity !== severity || c.service !== service) continue;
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

    // 3) nuovo cluster
    const template = tokens.join(' ');
    const id = this.db.insertCluster({ fingerprint: fp, template, severity, service, ts });
    this.clusters.set(id, { id, severity, service, tokens });
    this.byFingerprint.set(fp, id);
    return id;
  }
}

module.exports = { normalize, fingerprint, similarity, mergeTemplates, extractMessage, Clusterer };
