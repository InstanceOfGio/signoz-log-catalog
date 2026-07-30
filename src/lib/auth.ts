import crypto from 'node:crypto';
import type { Request, RequestHandler, Response, NextFunction } from 'express';
import type { BasicCredentials, AuthConfig, ApiKeyStore, GeneratedApiKey } from '../types';

// --- HTTP Basic (interactive clients) ----------------------------------------

/**
 * Parse an `Authorization: Basic <base64>` header into credentials.
 * Returns null when the header is absent, uses another scheme, or is malformed.
 */
export function parseBasicHeader(header: string | undefined): BasicCredentials | null {
  if (!header) return null;
  const sep = header.indexOf(' ');
  if (sep < 0) return null;
  if (header.slice(0, sep).toLowerCase() !== 'basic') return null;
  const decoded = Buffer.from(header.slice(sep + 1).trim(), 'base64').toString('utf8');
  // Only the first colon separates the two fields: passwords may contain colons.
  const colon = decoded.indexOf(':');
  if (colon < 0) return null;
  return { user: decoded.slice(0, colon), password: decoded.slice(colon + 1) };
}

/**
 * Constant-time string comparison. Both sides are hashed first so the compared
 * buffers always have the same length: that way neither the secret's content nor
 * its length can be inferred from response timing.
 */
export function safeEqual(a: string, b: string): boolean {
  const ha = crypto.createHash('sha256').update(a, 'utf8').digest();
  const hb = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(ha, hb);
}

export function credentialsMatch(got: BasicCredentials | null, expected: BasicCredentials): boolean {
  if (!got) return false;
  // Both halves are always compared — `&&` would short-circuit and let timing
  // reveal whether the username alone was already correct.
  const userOk = safeEqual(got.user, expected.user);
  const passOk = safeEqual(got.password, expected.password);
  return userOk && passOk;
}

// --- API keys (programmatic clients) ----------------------------------------

/** Marks keys as ours in logs and secret scanners, and rules out pasting the wrong token. */
const API_KEY_PREFIX = 'slc_';
const PREFIX_DISPLAY_LEN = 12;

/**
 * Keys are 256-bit random values, so guessing one is not a threat model and a plain
 * SHA-256 is the appropriate digest to store. (bcrypt/argon2 exist to slow down brute
 * force against *low-entropy human passwords*; they buy nothing here.)
 */
export function hashApiKey(key: string): string {
  return crypto.createHash('sha256').update(key, 'utf8').digest('hex');
}

export function generateApiKey(): GeneratedApiKey {
  const key = API_KEY_PREFIX + crypto.randomBytes(32).toString('base64url');
  return { key, prefix: key.slice(0, PREFIX_DISPLAY_LEN), hash: hashApiKey(key) };
}

/** Read an API key from `X-API-Key` or `Authorization: Bearer …`. Null when neither is present. */
export function parseApiKeyHeader(headers: { 'x-api-key'?: string | string[]; authorization?: string }): string | null {
  const raw = headers['x-api-key'];
  const fromHeader = (Array.isArray(raw) ? raw[0] : raw)?.trim();
  if (fromHeader) return fromHeader;
  const auth = headers.authorization;
  if (!auth) return null;
  const sep = auth.indexOf(' ');
  if (sep < 0 || auth.slice(0, sep).toLowerCase() !== 'bearer') return null;
  return auth.slice(sep + 1).trim() || null;
}

// --- The combined gate ------------------------------------------------------

/** Realms are quoted in the header, so quotes and backslashes cannot survive inside one. */
function sanitizeRealm(realm: string): string {
  const cleaned = realm.replace(/[\\"]/g, '').trim();
  return cleaned || 'Log Catalog';
}

/** Deliberately vague: which credential was wrong is not the client's business. */
function deny(res: Response, error: string, challenge?: string): void {
  if (challenge) res.setHeader('WWW-Authenticate', challenge);
  res.setHeader('Cache-Control', 'no-store');
  res.status(401).json({ error });
}

export interface AuthLayers {
  /** Basic credentials, or null when interactive login is not configured. */
  basic: BasicCredentials | null;
  realm: string;
  /** Key store, or null when API-key auth is not wired (tests, basic-only setups). */
  keys: ApiKeyStore | null;
  now?: () => number;
}

/**
 * One middleware, two credential types:
 *
 *  - a request carrying an API key is decided on that key alone — a bad key is a flat
 *    401 with no `WWW-Authenticate`, so scripts get an error instead of a browser prompt;
 *  - otherwise Basic applies, and its 401 challenge triggers the browser's own prompt;
 *  - with neither configured and no active key minted, the app is open (dev default).
 *
 * The key store is consulted per request, so `key revoke` takes effect immediately and
 * `key create` closes the door without a restart.
 */
export function createAuth({ basic, realm, keys, now = Date.now }: AuthLayers): RequestHandler {
  const challenge = `Basic realm="${sanitizeRealm(realm)}", charset="UTF-8"`;
  return (req: Request, res: Response, next: NextFunction) => {
    const presented = parseApiKeyHeader(req.headers);
    if (presented) {
      const row = keys?.findByHash(hashApiKey(presented));
      if (!row) {
        deny(res, 'Invalid API key.');
        return;
      }
      keys?.touch(row.id, now());
      next();
      return;
    }
    if (basic) {
      if (credentialsMatch(parseBasicHeader(req.headers.authorization), basic)) {
        next();
        return;
      }
      deny(res, 'Authentication required.', challenge);
      return;
    }
    if (keys?.hasActive()) {
      deny(res, 'API key required.');
      return;
    }
    next();
  };
}

/**
 * Build the gate from configuration. Returns null only when nothing can ever require
 * auth (no Basic credentials and no key store at all). A half-filled Basic
 * configuration throws instead of silently leaving the app open.
 */
export function resolveAuth(cfg: AuthConfig, keys: ApiKeyStore | null = null): RequestHandler | null {
  const user = cfg.authUser.trim();
  const password = cfg.authPassword;
  if ((user && !password) || (!user && password)) {
    throw new Error('Half-configured auth: set both AUTH_USER and AUTH_PASSWORD, or neither to disable it.');
  }
  const basic = user && password ? { user, password } : null;
  if (!basic && !keys) return null;
  return createAuth({ basic, realm: cfg.authRealm, keys });
}
