import config from '../config';
import { createSignozSource } from './signoz';
import { createFileSource } from './file';
import { resolveEnvironment } from '../environments';
import type { Environment, LogSource } from '../../types';

/**
 * Resolves a log source per environment. The adapter is chosen by LOG_SOURCE; the
 * environment supplies where to point it (URL, key, API version), so one process can
 * serve several SigNoz installations through the same code path.
 *
 * Sources are cached per environment id — they hold no per-request state.
 */
const cache = new Map<string, LogSource>();

function build(environment: Environment): LogSource {
  switch (config.logSource) {
    case 'signoz':
      return createSignozSource(environment);
    case 'file':
      return createFileSource(config.logFilePath);
    default:
      throw new Error(`Unknown LOG_SOURCE "${config.logSource}". Supported: signoz, file.`);
  }
}

export function sourceFor(environment: Environment): LogSource {
  const cached = cache.get(environment.id);
  if (cached) return cached;
  const source = build(environment);
  cache.set(environment.id, source);
  return source;
}

/** The declared environments, in order. The first one is the default for a request. */
export const environments = (): Environment[] => config.environments;

/**
 * The environment a request asked for, or the default. Null when the id is unknown or
 * nothing is configured — callers answer 400 rather than guessing an installation.
 */
export const environmentFor = (requested?: string | null): Environment | null =>
  resolveEnvironment(config.environments, requested);
