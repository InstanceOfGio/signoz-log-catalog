/**
 * Every user-facing string in one place. The design system is written in Italian, so
 * the UI is too; translating the app means writing a second object with this shape and
 * swapping the export — no component changes.
 *
 * Code, comments and API field names stay English.
 */

export const copy = {
  app: {
    name: 'cat a log',
    tagline: 'Un sistema per catalogare, non per leggere.',
  },

  topbar: {
    theme: { dark: 'dark', light: 'light', label: 'Tema' },
    density: { comfortable: 'comodo', compact: 'compatto', label: 'Densità' },
    sourcePrefix: 'source:',
  },

  controls: {
    legend: 'Intervallo e filtri di raccolta',
    environment: 'Environment',
    from: 'Da',
    to: 'A',
    service: 'Servizio',
    allServices: 'tutti i servizi',
    excluded: 'Severity escluse dalla raccolta',
    excludedHint: 'Le escluse non vengono nemmeno richieste al source.',
    presets: { m15: '15 min', h1: '1 h', h6: '6 h', h24: 'ultime 24h', d7: '7 g' },
    fetch: 'Raccogli',
    fetching: 'Raccolta…',
  },

  toolbar: {
    search: 'cerca nei pattern…',
    searchLabel: 'Cerca nei pattern',
    severityAll: 'tutte le severity',
    severityLabel: 'Filtra per severity',
    sort: { label: 'Ordinamento', count: 'occorrenze', recent: 'più recenti' },
    view: { label: 'Vista', rows: 'righe', cards: 'card', table: 'tabella' },
    summary: (clusters: string, occurrences: string) =>
      `${clusters} pattern · ${occurrences} occorrenze nell’intervallo`,
  },

  group: {
    occurrences: 'occorrenze',
    total: 'totale',
    lastSeen: 'ultimo',
    firstSeen: 'primo',
    service: 'servizio',
    level: 'livello',
    pattern: 'pattern',
    expand: 'Espandi il gruppo',
    collapse: 'Comprimi il gruppo',
    trace: 'trace',
    samples: (n: string) => `${n} eventi di esempio, dal più recente`,
    copyLatest: 'Copia ultimo',
    copied: 'Copiato',
    copyFailed: 'Copia non riuscita',
    deleteCluster: 'Elimina pattern',
    deleteConfirm: 'Eliminare questo pattern e tutti i suoi eventi dal catalogo?',
    attributes: 'attributi',
    openLatestTrace: 'apri ultimo trace',
  },

  source: {
    title: 'Source e riepilogo',
    connected: 'connesso',
    readOnly: 'source preconfigurato · sola lettura',
    patterns: 'pattern',
    events: 'eventi',
    lastFetch: 'ultima raccolta',
    never: 'mai',
    apiVersion: 'API',
    truncated: 'limite raggiunto, intervallo incompleto',
  },

  states: {
    loading: 'aggregazione in corso',
    loadingOf: (done: string, total: string) => `${done} / ${total} eventi`,
    emptyTitle: 'Nessun log in questa finestra',
    emptyBody: 'Il source è connesso ma non ha prodotto eventi nell’intervallo selezionato.',
    emptyAction: 'Allarga a 24h',
    noMatchTitle: (query: string) => `Nessun pattern per «${query}»`,
    noMatchBody: 'Prova a rimuovere un filtro o ad allargare la finestra temporale.',
    errorTitle: 'Source non raggiungibile',
    errorRetry: 'Riprova',
    errorDetails: 'Dettagli',
    emptyCatalogTitle: 'Catalogo vuoto',
    emptyCatalogBody: 'Nessun pattern archiviato. Raccogli dal source per popolare il catalogo.',
  },

  fetchResult: {
    ok: (parts: { fetched: string; inserted: string; duplicates: string; clusters: string; took: string }) =>
      `${parts.fetched} eventi raccolti in ${parts.took} · ${parts.inserted} nuovi · ${parts.duplicates} già in catalogo · ${parts.clusters} pattern aggiornati`,
    query: 'query inviata al source',
  },

  severityLegend: {
    title: 'Severity',
  },
} as const;
