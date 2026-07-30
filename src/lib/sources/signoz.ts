import { fetchLogs, fetchServices } from '../signoz';
import { traceUrlFor } from '../environments';
import type { Environment, LogSource } from '../../types';

/**
 * The SigNoz adapter: wraps the low-level SigNoz client (../signoz) behind the generic
 * LogSource interface. All SigNoz specifics (query DSL, API versions, trace deep-links)
 * stay in the client; this file only adapts the shape.
 *
 * One adapter per environment, so `id` records which installation a log came from and
 * provenance stays readable in the catalog's `source` column.
 */
export function createSignozSource(environment: Environment): LogSource {
  const target = {
    baseUrl: environment.baseUrl,
    apiKey: environment.apiKey,
    apiVersion: environment.apiVersion,
  };
  return {
    id: `signoz:${environment.id}`,
    name: `SigNoz (${environment.label})`,
    fetchLogs: (params) => fetchLogs(params, {}, target),
    listServices: (range) => fetchServices(range, {}, target),
    traceUrlFor: (traceId) => traceUrlFor(environment, traceId),
  };
}
