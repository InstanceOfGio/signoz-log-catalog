import type { Environment, PublicEnvironment } from '../types';

/**
 * Environment configuration, parsed from prefixed env vars rather than one JSON blob:
 * every field lands in its own variable, which is what makes a Kubernetes Secret
 * (`envFrom: secretRef`) or a `docker run -e` usable without escaping anything.
 *
 *   SIGNOZ_ENVIRONMENTS=prod,staging
 *   SIGNOZ_PROD_BASE_URL=…   SIGNOZ_PROD_API_KEY=…   SIGNOZ_PROD_LABEL=Production
 *
 * Kept pure (the env map is an argument) so the parsing rules are unit-testable.
 */

export type EnvMap = Record<string, string | undefined>;

export interface EnvironmentDefaults {
  apiVersion: string;
  traceUrl: string;
}

/** `pre-prod` → `SIGNOZ_PRE_PROD`, the prefix for that environment's variables. */
export function varPrefix(id: string): string {
  return (
    'SIGNOZ_' +
    id
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '_')
  );
}

const trimSlash = (url: string): string => url.trim().replace(/\/+$/, '');

/** The offline JSONL source has nothing to target, so it is its own single environment. */
export const FILE_ENVIRONMENT: Environment = {
  id: 'local',
  label: 'Local file',
  baseUrl: '',
  apiKey: '',
  apiVersion: '',
  traceUrlTemplate: '',
};

/**
 * The declared environments, in declaration order (the first is the default). With
 * SIGNOZ_ENVIRONMENTS empty, a bare SIGNOZ_BASE_URL still yields one environment called
 * `default` — the same id legacy catalogs are migrated to, so upgrading changes nothing.
 *
 * A declared id without a base URL throws: a dropdown entry that 404s on every fetch is
 * worse than a startup failure.
 */
export function parseEnvironments(env: EnvMap, defaults: EnvironmentDefaults): Environment[] {
  const declared = (env.SIGNOZ_ENVIRONMENTS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  if (!declared.length) {
    const baseUrl = trimSlash(env.SIGNOZ_BASE_URL || '');
    if (!baseUrl) return [];
    return [
      {
        id: 'default',
        label: env.SIGNOZ_LABEL?.trim() || 'default',
        baseUrl,
        apiKey: env.SIGNOZ_API_KEY || '',
        apiVersion: defaults.apiVersion,
        traceUrlTemplate: defaults.traceUrl.replace('{base}', baseUrl),
      },
    ];
  }

  const seen = new Set<string>();
  return declared.map((id) => {
    if (seen.has(id)) throw new Error(`Duplicate environment id "${id}" in SIGNOZ_ENVIRONMENTS.`);
    seen.add(id);
    const prefix = varPrefix(id);
    const baseUrl = trimSlash(env[`${prefix}_BASE_URL`] || '');
    if (!baseUrl) {
      throw new Error(`Environment "${id}" is declared in SIGNOZ_ENVIRONMENTS but ${prefix}_BASE_URL is not set.`);
    }
    const traceUrl = env[`${prefix}_TRACE_URL`] || defaults.traceUrl;
    return {
      id,
      label: env[`${prefix}_LABEL`]?.trim() || id,
      baseUrl,
      apiKey: env[`${prefix}_API_KEY`] || '',
      apiVersion: env[`${prefix}_API_VERSION`]?.trim() || defaults.apiVersion,
      traceUrlTemplate: traceUrl.replace('{base}', baseUrl),
    };
  });
}

/** Strips the API key — this is the shape the UI and /api/meta are allowed to see. */
export const publicEnvironment = ({ id, label, baseUrl }: Environment): PublicEnvironment => ({ id, label, baseUrl });

export function findEnvironment(environments: Environment[], id: string | null | undefined): Environment | null {
  if (!id) return null;
  return environments.find((e) => e.id === id) ?? null;
}

/**
 * The environment a request should act on: the requested one, or the first declared.
 * Returns null when the id is unknown, so callers answer 400 instead of silently
 * fetching from the wrong installation.
 */
export function resolveEnvironment(environments: Environment[], requested?: string | null): Environment | null {
  if (requested) return findEnvironment(environments, requested);
  return environments[0] ?? null;
}

export function traceUrlFor(env: Environment, traceId: string | null | undefined): string | null {
  if (!traceId || !env.traceUrlTemplate) return null;
  return env.traceUrlTemplate.replace('{traceId}', encodeURIComponent(traceId));
}
