import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, ApiError } from '../lib/api';
import { copy } from '../lib/copy';
import { count, duration } from '../lib/format';
import { DEFAULT_EXCLUDED } from '../lib/severity';
import type { Severity } from '../lib/severity';
import type { ClusterInRangeRow, Digest, FetchStatus, GroupView, Meta, Trends } from '../lib/types';
import { useDebounced } from './useDebounced';

const MINUTE = 60_000;
const DEFAULT_PRESET_MINUTES = 1440;

interface Range {
  start: number;
  end: number;
}

function presetRange(minutes: number): Range {
  const end = Date.now();
  return { start: end - minutes * MINUTE, end };
}

/**
 * All catalog state in one hook, so App stays a layout. Two groups of state that must
 * not be confused:
 *  - collection (environment, range, excluded severities) — what gets asked of the source
 *  - view (query, severity, sort, view) — how what is already catalogued is presented
 * Only the first triggers a fetch from the source; both re-read the local catalog.
 */
export function useCatalog() {
  const [meta, setMeta] = useState<Meta | null>(null);
  const [metaError, setMetaError] = useState<ApiError | null>(null);

  const [environment, setEnvironment] = useState('');
  const [services, setServices] = useState<string[]>([]);
  const [service, setService] = useState('');

  const [range, setRange] = useState<Range>(() => presetRange(DEFAULT_PRESET_MINUTES));
  const [activePreset, setActivePreset] = useState<number | null>(DEFAULT_PRESET_MINUTES);
  const [excluded, setExcluded] = useState<Severity[]>(DEFAULT_EXCLUDED);

  const [queryInput, setQueryInput] = useState('');
  const query = useDebounced(queryInput);
  const [severity, setSeverity] = useState('');
  const [sort, setSort] = useState<'count' | 'recent'>('count');
  const [view, setView] = useState<GroupView>('rows');

  const [clusters, setClusters] = useState<ClusterInRangeRow[] | null>(null);
  const [listError, setListError] = useState<ApiError | null>(null);
  const [digest, setDigest] = useState<Digest | null>(null);
  const [trends, setTrends] = useState<Trends | null>(null);

  const [expanded, setExpanded] = useState<ReadonlySet<number>>(() => new Set());
  const [fetching, setFetching] = useState(false);
  const [status, setStatus] = useState<FetchStatus | null>(null);

  // Bumped after anything that changes the catalog (a source fetch, a delete), which is
  // how the reload stays in one place instead of being repeated at every call site.
  const [reloadToken, setReloadToken] = useState(0);
  const reload = useCallback(() => setReloadToken((n) => n + 1), []);

  // --- meta: environments, source, all-time stats -----------------------------
  useEffect(() => {
    let live = true;
    api
      .meta()
      .then((m) => {
        if (!live) return;
        setMeta(m);
        setMetaError(null);
        setEnvironment((current) => {
          const ids = m.configured.map((e) => e.id);
          if (current && ids.includes(current)) return current;
          return m.defaults.environment ?? ids[0] ?? '';
        });
      })
      .catch((err: unknown) => {
        if (live) setMetaError(err instanceof ApiError ? err : new ApiError(String(err), 0));
      });
    return () => {
      live = false;
    };
  }, [reloadToken]);

  // --- services for the picker, per environment -------------------------------
  useEffect(() => {
    if (!meta) return;
    let live = true;
    api
      .discover(environment || undefined)
      .then((d) => {
        if (!live) return;
        setServices(d.services);
        // A service that does not exist in the new environment cannot stay selected.
        setService((current) => (current && d.services.includes(current) ? current : ''));
      })
      .catch(() => {
        // Source unreachable: the picker degrades to empty, the catalog still reads.
        if (live) setServices([]);
      });
    return () => {
      live = false;
    };
  }, [environment, meta, reloadToken]);

  // --- the catalog itself -----------------------------------------------------
  useEffect(() => {
    if (!Number.isFinite(range.start) || !Number.isFinite(range.end) || range.start >= range.end) return;
    let live = true;
    api
      .clusters({
        start: range.start,
        end: range.end,
        environment: environment || undefined,
        service: service || undefined,
        severity: severity || undefined,
        q: query || undefined,
        sort,
      })
      .then((res) => {
        if (!live) return;
        // Result and error land together, so the list is never showing one while the
        // other is still true from the previous request.
        setClusters(res.clusters);
        setListError(null);
      })
      .catch((err: unknown) => {
        if (live) setListError(err instanceof ApiError ? err : new ApiError(String(err), 0));
      });
    return () => {
      live = false;
    };
  }, [range, environment, service, severity, query, sort, reloadToken]);

  // --- insights: window totals and the comparison with the previous window ----
  useEffect(() => {
    if (!Number.isFinite(range.start) || !Number.isFinite(range.end) || range.start >= range.end) return;
    let live = true;
    const params = {
      start: range.start,
      end: range.end,
      environment: environment || undefined,
      service: service || undefined,
      top: 100,
    };
    api
      .digest(params)
      .then((d) => live && setDigest(d))
      .catch(() => live && setDigest(null));
    api
      .trends(params)
      .then((t) => live && setTrends(t))
      .catch(() => live && setTrends(null));
    return () => {
      live = false;
    };
  }, [range, environment, service, reloadToken]);

  /** Previous-window counts, keyed by cluster id, for the trend badge on cards. */
  const baseline = useMemo(() => {
    const map = new Map<number, number>();
    if (!trends) return map;
    for (const item of [...trends.new, ...trends.spiking, ...trends.resolved]) {
      map.set(item.id, item.baselineCount);
    }
    return map;
  }, [trends]);

  const growing = trends ? trends.new.length + trends.spiking.length : null;

  const occurrences = useMemo(() => (clusters ?? []).reduce((sum, c) => sum + c.inRange, 0), [clusters]);

  const applyPreset = useCallback((minutes: number) => {
    setActivePreset(minutes);
    setRange(presetRange(minutes));
  }, []);

  const setManualRange = useCallback((start: number, end: number) => {
    setActivePreset(null);
    setRange({ start, end });
  }, []);

  const toggleExcluded = useCallback((level: Severity) => {
    setExcluded((current) => (current.includes(level) ? current.filter((s) => s !== level) : [...current, level]));
  }, []);

  const toggleExpanded = useCallback((id: number) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }, []);

  const changeEnvironment = useCallback((id: string) => {
    // Cluster ids are not comparable across environments, so nothing stays open.
    setExpanded(new Set());
    setEnvironment(id);
  }, []);

  /** Ask the source for the selected window and ingest what comes back. */
  const collect = useCallback(async () => {
    setFetching(true);
    setStatus(null);
    try {
      const result = await api.fetchLogs({
        environment: environment || undefined,
        start: range.start,
        end: range.end,
        services: service ? [service] : undefined,
        excludeSeverities: excluded,
      });
      setStatus({
        kind: 'ok',
        message:
          copy.fetchResult.ok({
            fetched: count(result.fetched),
            inserted: count(result.inserted),
            duplicates: count(result.duplicates),
            clusters: count(result.clustersTouched),
            took: duration(result.durationMs),
          }) + (result.truncated ? ` · ${copy.source.truncated}` : ''),
        query: result.expression || undefined,
      });
      reload();
    } catch (err: unknown) {
      setStatus({ kind: 'error', message: err instanceof ApiError ? err.message : String(err) });
    }
    setFetching(false);
  }, [environment, range, service, excluded, reload]);

  return {
    meta,
    metaError,
    environment,
    changeEnvironment,
    services,
    service,
    setService,
    range,
    activePreset,
    applyPreset,
    setManualRange,
    excluded,
    toggleExcluded,
    queryInput,
    setQueryInput,
    query,
    severity,
    setSeverity,
    sort,
    setSort,
    view,
    setView,
    clusters,
    listError,
    digest,
    trends,
    baseline,
    growing,
    occurrences,
    expanded,
    toggleExpanded,
    fetching,
    status,
    collect,
    reload,
    defaultPresetMinutes: DEFAULT_PRESET_MINUTES,
  };
}
