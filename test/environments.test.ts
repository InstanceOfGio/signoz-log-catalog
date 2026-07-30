import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  varPrefix,
  parseEnvironments,
  publicEnvironment,
  resolveEnvironment,
  findEnvironment,
  traceUrlFor,
} from '../src/lib/environments';
import { fingerprint, fingerprintNamespace, LEGACY_ENVIRONMENT } from '../src/lib/clustering';
import type { EnvMap } from '../src/lib/environments';

const defaults = { apiVersion: 'auto', traceUrl: '{base}/trace/{traceId}' };

// ---------- varPrefix ----------

test('varPrefix: ids become upper-case variable prefixes, punctuation to underscores', () => {
  assert.equal(varPrefix('prod'), 'SIGNOZ_PROD');
  assert.equal(varPrefix('pre-prod'), 'SIGNOZ_PRE_PROD');
  assert.equal(varPrefix('eu.west-1'), 'SIGNOZ_EU_WEST_1');
  assert.equal(varPrefix('  staging  '), 'SIGNOZ_STAGING');
});

// ---------- parseEnvironments ----------

test('parseEnvironments: nothing configured yields no environments', () => {
  assert.deepEqual(parseEnvironments({}, defaults), []);
});

test('parseEnvironments: a bare SIGNOZ_BASE_URL is the single `default` environment', () => {
  const envs = parseEnvironments({ SIGNOZ_BASE_URL: 'https://signoz.example/', SIGNOZ_API_KEY: 'k' }, defaults);
  assert.equal(envs.length, 1);
  assert.deepEqual(envs[0], {
    id: 'default',
    label: 'default',
    baseUrl: 'https://signoz.example', // trailing slash stripped
    apiKey: 'k',
    apiVersion: 'auto',
    traceUrlTemplate: 'https://signoz.example/trace/{traceId}',
  });
});

test('parseEnvironments: declared ids keep their order — the first one is the default', () => {
  const env: EnvMap = {
    SIGNOZ_ENVIRONMENTS: 'prod, staging ,dev',
    SIGNOZ_PROD_BASE_URL: 'https://prod.example',
    SIGNOZ_STAGING_BASE_URL: 'https://staging.example',
    SIGNOZ_DEV_BASE_URL: 'https://dev.example',
  };
  assert.deepEqual(
    parseEnvironments(env, defaults).map((e) => e.id),
    ['prod', 'staging', 'dev'],
  );
});

test('parseEnvironments: per-environment key, label, version and trace template', () => {
  const env: EnvMap = {
    SIGNOZ_ENVIRONMENTS: 'pre-prod',
    SIGNOZ_PRE_PROD_BASE_URL: 'https://pre.example',
    SIGNOZ_PRE_PROD_API_KEY: 'secret',
    SIGNOZ_PRE_PROD_LABEL: 'Pre-production',
    SIGNOZ_PRE_PROD_API_VERSION: 'v4',
    SIGNOZ_PRE_PROD_TRACE_URL: '{base}/logs/{traceId}',
  };
  assert.deepEqual(parseEnvironments(env, defaults), [
    {
      id: 'pre-prod',
      label: 'Pre-production',
      baseUrl: 'https://pre.example',
      apiKey: 'secret',
      apiVersion: 'v4',
      traceUrlTemplate: 'https://pre.example/logs/{traceId}',
    },
  ]);
});

test('parseEnvironments: unset per-environment fields fall back to the globals', () => {
  const [env] = parseEnvironments(
    { SIGNOZ_ENVIRONMENTS: 'prod', SIGNOZ_PROD_BASE_URL: 'https://prod.example' },
    { apiVersion: 'v5', traceUrl: '{base}/t/{traceId}' },
  );
  assert.equal(env.label, 'prod'); // the id doubles as the label
  assert.equal(env.apiVersion, 'v5');
  assert.equal(env.apiKey, '');
  assert.equal(env.traceUrlTemplate, 'https://prod.example/t/{traceId}');
});

test('parseEnvironments: a declared id with no base URL is a startup error', () => {
  assert.throws(
    () => parseEnvironments({ SIGNOZ_ENVIRONMENTS: 'prod,staging', SIGNOZ_PROD_BASE_URL: 'https://p' }, defaults),
    /Environment "staging".*SIGNOZ_STAGING_BASE_URL is not set/,
  );
});

test('parseEnvironments: duplicate ids are rejected rather than silently collapsed', () => {
  assert.throws(
    () => parseEnvironments({ SIGNOZ_ENVIRONMENTS: 'prod,prod', SIGNOZ_PROD_BASE_URL: 'https://p' }, defaults),
    /Duplicate environment id "prod"/,
  );
});

test('parseEnvironments: the shorthand is ignored once environments are declared', () => {
  const envs = parseEnvironments(
    {
      SIGNOZ_ENVIRONMENTS: 'prod',
      SIGNOZ_PROD_BASE_URL: 'https://prod.example',
      SIGNOZ_BASE_URL: 'https://legacy.example',
    },
    defaults,
  );
  assert.deepEqual(
    envs.map((e) => e.baseUrl),
    ['https://prod.example'],
  );
});

// ---------- selection and exposure ----------

const three = parseEnvironments(
  {
    SIGNOZ_ENVIRONMENTS: 'prod,staging',
    SIGNOZ_PROD_BASE_URL: 'https://prod.example',
    SIGNOZ_PROD_API_KEY: 'prod-key',
    SIGNOZ_STAGING_BASE_URL: 'https://staging.example',
  },
  defaults,
);

test('publicEnvironment: the API key never leaves the process', () => {
  const shown = publicEnvironment(three[0]);
  assert.deepEqual(shown, { id: 'prod', label: 'prod', baseUrl: 'https://prod.example' });
  assert.equal('apiKey' in shown, false);
});

test('resolveEnvironment: no request means the first declared one', () => {
  assert.equal(resolveEnvironment(three)?.id, 'prod');
  assert.equal(resolveEnvironment(three, 'staging')?.id, 'staging');
});

test('resolveEnvironment: an unknown id resolves to null, never to a fallback', () => {
  // Falling back here would query — or fetch from — the wrong installation.
  assert.equal(resolveEnvironment(three, 'nope'), null);
  assert.equal(resolveEnvironment([], undefined), null);
  assert.equal(findEnvironment(three, null), null);
});

test('traceUrlFor: substitutes and encodes, and stays null without a template', () => {
  assert.equal(traceUrlFor(three[0], 'abc/1'), 'https://prod.example/trace/abc%2F1');
  assert.equal(traceUrlFor(three[0], null), null);
  assert.equal(traceUrlFor({ ...three[0], traceUrlTemplate: '' }, 'abc'), null);
});

// ---------- fingerprint namespacing ----------

test('fingerprintNamespace: the legacy environment maps to no namespace', () => {
  assert.equal(fingerprintNamespace(LEGACY_ENVIRONMENT), '');
  assert.equal(fingerprintNamespace('prod'), 'prod');
});

test('fingerprint: the same log in two environments yields two different clusters', () => {
  const tokens = ['connection', 'refused'];
  const prod = fingerprint('ERROR', 'svc', tokens, 'prod');
  const staging = fingerprint('ERROR', 'svc', tokens, 'staging');
  assert.notEqual(prod, staging);
});

test('fingerprint: the legacy environment hashes exactly as before namespacing existed', () => {
  const tokens = ['disk', 'full'];
  // The un-namespaced hash is what catalogs created before multi-environment hold; an
  // upgrade must not fork every cluster in two.
  assert.equal(fingerprint('ERROR', 'svc', tokens), fingerprint('ERROR', 'svc', tokens, ''));
  assert.equal(
    fingerprint('ERROR', 'svc', tokens, fingerprintNamespace(LEGACY_ENVIRONMENT)),
    fingerprint('ERROR', 'svc', tokens),
  );
});
