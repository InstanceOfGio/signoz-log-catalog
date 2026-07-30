import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Request, Response } from 'express';
import {
  parseBasicHeader,
  safeEqual,
  credentialsMatch,
  createAuth,
  resolveAuth,
  generateApiKey,
  hashApiKey,
  parseApiKeyHeader,
} from '../src/lib/auth';
import type { ApiKeyRow, ApiKeyStore } from '../src/types';

const encode = (user: string, password: string) => 'Basic ' + Buffer.from(`${user}:${password}`).toString('base64');

// ---------- parseBasicHeader ----------

test('parseBasicHeader: decodes a well-formed header', () => {
  assert.deepEqual(parseBasicHeader(encode('gio', 's3cret')), { user: 'gio', password: 's3cret' });
});

test('parseBasicHeader: scheme match is case-insensitive', () => {
  const header = encode('gio', 's3cret').replace('Basic', 'BASIC');
  assert.deepEqual(parseBasicHeader(header), { user: 'gio', password: 's3cret' });
});

test('parseBasicHeader: only the first colon splits, so colons in passwords survive', () => {
  assert.deepEqual(parseBasicHeader(encode('gio', 'a:b:c')), { user: 'gio', password: 'a:b:c' });
});

test('parseBasicHeader: rejects missing, other-scheme and malformed headers', () => {
  assert.equal(parseBasicHeader(undefined), null);
  assert.equal(parseBasicHeader(''), null);
  assert.equal(parseBasicHeader('Basic'), null);
  assert.equal(parseBasicHeader('Bearer ' + Buffer.from('gio:s3cret').toString('base64')), null);
  // valid base64, but no colon inside
  assert.equal(parseBasicHeader('Basic ' + Buffer.from('nocolon').toString('base64')), null);
});

// ---------- safeEqual / credentialsMatch ----------

test('safeEqual: equal strings match, different ones and different lengths do not', () => {
  assert.equal(safeEqual('abc', 'abc'), true);
  assert.equal(safeEqual('abc', 'abd'), false);
  assert.equal(safeEqual('abc', 'abcdef'), false);
  assert.equal(safeEqual('', ''), true);
});

test('credentialsMatch: both halves must match', () => {
  const expected = { user: 'gio', password: 's3cret' };
  assert.equal(credentialsMatch({ user: 'gio', password: 's3cret' }, expected), true);
  assert.equal(credentialsMatch({ user: 'gio', password: 'wrong' }, expected), false);
  assert.equal(credentialsMatch({ user: 'other', password: 's3cret' }, expected), false);
  assert.equal(credentialsMatch(null, expected), false);
});

// ---------- API keys ----------

test('generateApiKey: prefixed, high-entropy, and only its digest is derivable', () => {
  const a = generateApiKey();
  const b = generateApiKey();
  assert.ok(a.key.startsWith('slc_'), a.key);
  assert.notEqual(a.key, b.key);
  assert.ok(a.key.length > 40, `too short: ${a.key.length}`);
  assert.equal(a.prefix, a.key.slice(0, 12));
  assert.equal(a.hash, hashApiKey(a.key));
  // The digest must not contain the key, or storing it would defeat the point.
  assert.ok(!a.hash.includes(a.key.slice(4)));
});

test('hashApiKey: stable per key, different across keys', () => {
  assert.equal(hashApiKey('slc_abc'), hashApiKey('slc_abc'));
  assert.notEqual(hashApiKey('slc_abc'), hashApiKey('slc_abd'));
  assert.equal(hashApiKey('slc_abc').length, 64);
});

test('parseApiKeyHeader: reads X-API-Key, Bearer tokens, and nothing else', () => {
  assert.equal(parseApiKeyHeader({ 'x-api-key': 'slc_k' }), 'slc_k');
  assert.equal(parseApiKeyHeader({ 'x-api-key': ['slc_k', 'slc_other'] }), 'slc_k');
  assert.equal(parseApiKeyHeader({ authorization: 'Bearer slc_k' }), 'slc_k');
  assert.equal(parseApiKeyHeader({ authorization: 'bearer slc_k' }), 'slc_k');
  // Basic is the other layer's business, and empty/absent values are not keys.
  assert.equal(parseApiKeyHeader({ authorization: encode('gio', 'pw') }), null);
  assert.equal(parseApiKeyHeader({}), null);
  assert.equal(parseApiKeyHeader({ 'x-api-key': '  ' }), null);
  assert.equal(parseApiKeyHeader({ authorization: 'Bearer   ' }), null);
});

/** In-memory ApiKeyStore: same contract as the SQLite one, no DB involved. */
function fakeStore(keys: Array<{ id: number; key: string; revoked?: boolean }>): ApiKeyStore & { touched: number[] } {
  const touched: number[] = [];
  const rows: ApiKeyRow[] = keys.map((k) => ({
    id: k.id,
    name: `key-${k.id}`,
    prefix: k.key.slice(0, 12),
    hash: hashApiKey(k.key),
    created_at: 1,
    last_used_at: null,
    revoked_at: k.revoked ? 2 : null,
  }));
  return {
    touched,
    findByHash: (hash) => rows.find((r) => r.hash === hash && r.revoked_at === null),
    touch: (id) => {
      touched.push(id);
    },
    hasActive: () => rows.some((r) => r.revoked_at === null),
  };
}

// ---------- createAuth ----------

/** Minimal Express req/res doubles: enough to observe status, headers and next(). */
function fakeExchange(authorization?: string, apiKey?: string) {
  const headers: Record<string, string> = {};
  let status = 0;
  let body: unknown = null;
  let nexted = false;
  const req = { headers: { authorization, 'x-api-key': apiKey } } as unknown as Request;
  const res = {
    setHeader: (k: string, v: string) => {
      headers[k] = v;
    },
    status: (code: number) => {
      status = code;
      return res;
    },
    json: (payload: unknown) => {
      body = payload;
      return res;
    },
  } as unknown as Response & { setHeader: (k: string, v: string) => void };
  return {
    req,
    res,
    next: () => {
      nexted = true;
    },
    result: () => ({ status, headers, body, nexted }),
  };
}

const basicOnly = { basic: { user: 'gio', password: 's3cret' }, realm: 'Log Catalog', keys: null };

test('createAuth: valid basic credentials call next() and set no challenge', () => {
  const auth = createAuth(basicOnly);
  const ex = fakeExchange(encode('gio', 's3cret'));
  auth(ex.req, ex.res, ex.next);
  const r = ex.result();
  assert.equal(r.nexted, true);
  assert.equal(r.status, 0);
  assert.equal(r.headers['WWW-Authenticate'], undefined);
});

test('createAuth: a missing header yields a 401 challenge, not a pass-through', () => {
  const auth = createAuth(basicOnly);
  const ex = fakeExchange(undefined);
  auth(ex.req, ex.res, ex.next);
  const r = ex.result();
  assert.equal(r.nexted, false);
  assert.equal(r.status, 401);
  assert.equal(r.headers['WWW-Authenticate'], 'Basic realm="Log Catalog", charset="UTF-8"');
  assert.equal(r.headers['Cache-Control'], 'no-store');
});

test('createAuth: wrong password is rejected and the reason is not disclosed', () => {
  const auth = createAuth(basicOnly);
  const ex = fakeExchange(encode('gio', 'nope'));
  auth(ex.req, ex.res, ex.next);
  const r = ex.result();
  assert.equal(r.nexted, false);
  assert.equal(r.status, 401);
  assert.deepEqual(r.body, { error: 'Authentication required.' });
});

test('createAuth: quotes in the realm cannot break out of the header', () => {
  const auth = createAuth({ ...basicOnly, realm: 'we"ird\\realm' });
  const ex = fakeExchange(undefined);
  auth(ex.req, ex.res, ex.next);
  assert.equal(ex.result().headers['WWW-Authenticate'], 'Basic realm="weirdrealm", charset="UTF-8"');
});

test('createAuth: a valid API key passes and is recorded as used', () => {
  const store = fakeStore([{ id: 7, key: 'slc_good' }]);
  const auth = createAuth({ basic: null, realm: 'r', keys: store, now: () => 1234 });
  const ex = fakeExchange(undefined, 'slc_good');
  auth(ex.req, ex.res, ex.next);
  assert.equal(ex.result().nexted, true);
  assert.deepEqual(store.touched, [7]);
});

test('createAuth: a Bearer token is accepted the same way as X-API-Key', () => {
  const store = fakeStore([{ id: 7, key: 'slc_good' }]);
  const auth = createAuth({ basic: null, realm: 'r', keys: store });
  const ex = fakeExchange('Bearer slc_good');
  auth(ex.req, ex.res, ex.next);
  assert.equal(ex.result().nexted, true);
});

test('createAuth: a bad key is a flat 401 with no browser challenge', () => {
  const store = fakeStore([{ id: 7, key: 'slc_good' }]);
  const auth = createAuth({ basic: null, realm: 'r', keys: store });
  const ex = fakeExchange(undefined, 'slc_wrong');
  auth(ex.req, ex.res, ex.next);
  const r = ex.result();
  assert.equal(r.nexted, false);
  assert.equal(r.status, 401);
  assert.deepEqual(r.body, { error: 'Invalid API key.' });
  assert.equal(r.headers['WWW-Authenticate'], undefined);
  assert.deepEqual(store.touched, []);
});

test('createAuth: a revoked key stops working', () => {
  const store = fakeStore([{ id: 7, key: 'slc_old', revoked: true }]);
  const auth = createAuth({ basic: null, realm: 'r', keys: store });
  const ex = fakeExchange(undefined, 'slc_old');
  auth(ex.req, ex.res, ex.next);
  assert.equal(ex.result().status, 401);
});

test('createAuth: a presented key is never rescued by valid basic credentials', () => {
  const store = fakeStore([{ id: 7, key: 'slc_good' }]);
  const auth = createAuth({ ...basicOnly, keys: store });
  const ex = fakeExchange(undefined, 'slc_wrong');
  auth(ex.req, ex.res, ex.next);
  assert.equal(ex.result().status, 401);
  assert.equal(ex.result().nexted, false);
});

test('createAuth: with an active key and no basic, unauthenticated requests are refused', () => {
  const store = fakeStore([{ id: 7, key: 'slc_good' }]);
  const auth = createAuth({ basic: null, realm: 'r', keys: store });
  const ex = fakeExchange(undefined);
  auth(ex.req, ex.res, ex.next);
  assert.equal(ex.result().status, 401);
  assert.deepEqual(ex.result().body, { error: 'API key required.' });
});

test('createAuth: no basic and no active key leaves the app open (dev default)', () => {
  const store = fakeStore([{ id: 7, key: 'slc_old', revoked: true }]);
  const auth = createAuth({ basic: null, realm: 'r', keys: store });
  const ex = fakeExchange(undefined);
  auth(ex.req, ex.res, ex.next);
  assert.equal(ex.result().nexted, true);
});

// ---------- resolveAuth ----------

test('resolveAuth: nothing configured and no store disables auth entirely', () => {
  assert.equal(resolveAuth({ authUser: '', authPassword: '', authRealm: 'Log Catalog' }), null);
  assert.equal(resolveAuth({ authUser: '   ', authPassword: '', authRealm: 'Log Catalog' }), null);
});

test('resolveAuth: a half-filled configuration throws instead of leaving the app open', () => {
  assert.throws(() => resolveAuth({ authUser: 'gio', authPassword: '', authRealm: 'r' }), /Half-configured auth/);
  assert.throws(() => resolveAuth({ authUser: '', authPassword: 'pw', authRealm: 'r' }), /Half-configured auth/);
});

test('resolveAuth: both set returns working middleware', () => {
  const auth = resolveAuth({ authUser: 'gio', authPassword: 's3cret', authRealm: 'Log Catalog' });
  assert.ok(auth);
  const ok = fakeExchange(encode('gio', 's3cret'));
  auth!(ok.req, ok.res, ok.next);
  assert.equal(ok.result().nexted, true);
});

test('resolveAuth: a key store alone is enough to install the gate', () => {
  const store = fakeStore([{ id: 1, key: 'slc_good' }]);
  const auth = resolveAuth({ authUser: '', authPassword: '', authRealm: 'r' }, store);
  assert.ok(auth);
  const denied = fakeExchange(undefined);
  auth!(denied.req, denied.res, denied.next);
  assert.equal(denied.result().status, 401);
});
