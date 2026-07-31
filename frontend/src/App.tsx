import styles from './App.module.css';
import { useAppearance } from './hooks/useAppearance';
import { useCatalog } from './hooks/useCatalog';
import { copy } from './lib/copy';
import type { ClusterInRangeRow } from './lib/types';
import { Controls } from './patterns/Controls';
import { GroupCards } from './patterns/GroupCards';
import { GroupDetail } from './patterns/GroupDetail';
import { GroupRows } from './patterns/GroupRows';
import { GroupTable } from './patterns/GroupTable';
import type { GroupViewProps } from './patterns/group';
import { SeverityVolume, SourceCard, SummaryLayout } from './patterns/Summary';
import { Toolbar } from './patterns/Toolbar';
import { TopBar } from './patterns/TopBar';
import { EmptyState, ErrorState, SkeletonRows } from './states/States';

export function App() {
  const { theme, density, toggleTheme, toggleDensity } = useAppearance();
  const catalog = useCatalog();
  const {
    meta,
    metaError,
    environment,
    clusters,
    listError,
    expanded,
    toggleExpanded,
    range,
    reload,
    defaultPresetMinutes,
  } = catalog;

  const environmentLabel = meta?.configured.find((e) => e.id === environment)?.label || environment || '—';

  const renderDetail = (cluster: ClusterInRangeRow) => (
    <GroupDetail
      clusterId={cluster.id}
      environment={cluster.environment || environment}
      start={range.start}
      end={range.end}
      traceTemplates={meta?.defaults.traceUrlTemplates ?? {}}
      onDeleted={reload}
    />
  );

  const groupProps: GroupViewProps = {
    clusters: clusters ?? [],
    expanded,
    onToggle: toggleExpanded,
    // With one environment the tag would repeat on every row and say nothing.
    showEnvironment: (meta?.configured.length ?? 0) > 1,
    baseline: catalog.baseline,
    renderDetail,
  };

  return (
    <div className={styles.page}>
      <TopBar
        sourceName={meta?.source?.name ?? null}
        connected={Boolean(meta?.source)}
        theme={theme}
        density={density}
        onToggleTheme={toggleTheme}
        onToggleDensity={toggleDensity}
      />

      <main className={styles.wrap}>
        <p className={styles.tagline}>{copy.app.tagline}</p>

        {metaError && (
          <ErrorState
            detail={`${copy.topbar.sourcePrefix} ${environmentLabel}`}
            message={metaError.message}
            onRetry={reload}
          />
        )}

        <Controls
          environments={meta?.configured ?? []}
          environment={environment}
          onEnvironment={catalog.changeEnvironment}
          services={catalog.services}
          service={catalog.service}
          onService={catalog.setService}
          start={range.start}
          end={range.end}
          onRange={catalog.setManualRange}
          activePreset={catalog.activePreset}
          onPreset={catalog.applyPreset}
          excluded={catalog.excluded}
          onToggleExcluded={catalog.toggleExcluded}
          busy={catalog.fetching}
          onFetch={catalog.collect}
          status={catalog.status}
        />

        <SummaryLayout>
          <SourceCard
            sourceName={meta?.source?.name ?? null}
            environmentLabel={environmentLabel}
            stats={meta?.stats ?? null}
            digest={catalog.digest}
            growing={catalog.growing}
            lastFetch={meta?.lastFetch ?? null}
          />
          <SeverityVolume digest={catalog.digest} />
        </SummaryLayout>

        <Toolbar
          clusters={clusters?.length ?? 0}
          occurrences={catalog.occurrences}
          query={catalog.queryInput}
          onQuery={catalog.setQueryInput}
          severity={catalog.severity}
          onSeverity={catalog.setSeverity}
          sort={catalog.sort}
          onSort={catalog.setSort}
          view={catalog.view}
          onView={catalog.setView}
        />

        <div className={styles.results}>
          {listError ? (
            <ErrorState
              detail={`${copy.topbar.sourcePrefix} ${environmentLabel}`}
              message={listError.message}
              onRetry={reload}
            />
          ) : clusters === null ? (
            <SkeletonRows />
          ) : clusters.length === 0 ? (
            // Three different nothings: an active filter, an empty window, an empty catalog.
            catalog.query ? (
              <EmptyState title={copy.states.noMatchTitle(catalog.query)} body={copy.states.noMatchBody} />
            ) : (meta?.stats.clusters ?? 0) > 0 ? (
              <EmptyState
                title={copy.states.emptyTitle}
                body={copy.states.emptyBody}
                action={{ label: copy.states.emptyAction, onClick: () => catalog.applyPreset(defaultPresetMinutes) }}
              />
            ) : (
              <EmptyState title={copy.states.emptyCatalogTitle} body={copy.states.emptyCatalogBody} />
            )
          ) : catalog.view === 'cards' ? (
            <GroupCards {...groupProps} />
          ) : catalog.view === 'table' ? (
            <GroupTable {...groupProps} />
          ) : (
            <GroupRows {...groupProps} />
          )}
        </div>
      </main>
    </div>
  );
}
