# signoz-log-catalog

Piccolo servizio Node (BE + FE) che scarica i log da SigNoz, unisce quelli simili in cluster e li cataloga in un DB SQLite locale. Pensato per rispondere alla domanda: "che errori sta facendo `bs-food`, e quanti per tipo?"

Query di default: `service.name IN ('bs-food') AND severity_text NOT IN ('INFO', 'DEBUG', '')`.

## Setup

Serve Node 18+.

```bash
npm install
cp .env.example .env
# modifica .env: inserisci SIGNOZ_API_KEY
npm start          # → http://localhost:3199
```

La API key si crea in SigNoz: nelle versioni recenti in **Settings → Service Accounts → (crea account) → tab Keys**; nelle versioni più vecchie in **Settings → API Keys**. Viene inviata nell'header `SIGNOZ-API-KEY`.

## Uso

**Interfaccia web** (`npm start`): scegli l'intervallo (preset o da/a), servizi e severità da escludere, poi "Scarica da SigNoz". La tabella mostra i cluster ordinati per occorrenze; click su una riga per vedere i log di esempio completi (body + attributi) ed eventualmente eliminare il cluster. La ricerca e i filtri temporali lavorano sul DB locale, quindi puoi ri-consultare periodi già scaricati senza toccare SigNoz.

**Da terminale** (lo "scriptino"):

```bash
npm run fetch -- --hours 6
npm run fetch -- --minutes 30 --service bs-food
npm run fetch -- --from "2026-07-22T00:00" --to "2026-07-23T00:00"
npm run fetch -- --hours 24 --exclude INFO,DEBUG,WARN --max 5000
```

Scarica, clusterizza nello stesso DB e stampa la top dei cluster.

**Demo senza produzione**: in un terminale `npm run mock` (finto SigNoz su :4319 con log sintetici), in un altro `SIGNOZ_BASE_URL=http://localhost:4319 npm start`.

## Come funziona il matching dei log simili

Il body può essere enorme e pieno di parti variabili, quindi il matching avviene in quattro passi (vedi `lib/clustering.js`):

1. **Estrazione** — se il body è JSON si usa il campo "messaggio" più probabile (`message`, `msg`, `error`, `err.message`, prima riga di `stack`, ...) invece dell'intero blob. Il testo analizzato è comunque troncato (`MAX_BODY_CHARS`, default 4000).
2. **Masking** — le parti variabili diventano placeholder: uuid → `‹uuid›`, numeri → `‹num›`, timestamp → `‹ts›`, ip, hex lunghi, base64, durate (`154ms`), query string degli URL. Due log identici a meno degli id producono lo stesso *template*.
3. **Fingerprint** — `sha1(severity | service | template)`: il grosso dei log si aggancia al proprio cluster con un lookup O(1).
4. **Merge fuzzy** — se il fingerprint è nuovo, il template viene confrontato token per token con i cluster esistenti (stessa severity+service, lunghezza simile). Se la similarità posizionale supera `SIM_THRESHOLD` (default 0.72) il log confluisce nel cluster e i token divergenti diventano `‹*›` (approccio stile [Drain](https://github.com/logpai/Drain3)). Es: `Connection to db-primary refused` + `Connection to db-replica refused` → `Connection to ‹*› refused`.

Il fingerprint originale del log viene salvato come alias del cluster, quindi le occorrenze successive della stessa variante tornano al match esatto.

**Tuning**: se vedi cluster che dovrebbero essere uniti, abbassa `SIM_THRESHOLD` (es. 0.6); se vengono uniti log che vuoi distinti, alzala (es. 0.85). Cambiare soglia influisce solo sui log futuri.

## Dati e dedup

Tutto in SQLite (`data/catalog.db`, WAL): tabelle `clusters`, `cluster_fingerprints` (alias), `logs`, `fetch_runs` (storico dei download). Ogni log è deduplicato sull'id SigNoz (`INSERT OR IGNORE`), quindi ri-scaricare intervalli sovrapposti non gonfia i conteggi. Il body salvato è troncato a `MAX_STORED_BODY_CHARS` (default 20000).

## API

| Metodo | Percorso | Descrizione |
| --- | --- | --- |
| `POST` | `/api/fetch` | body `{ start, end, services[], excludeSeverities[], extraFilter?, maxLogs? }` (epoch ms) → scarica da SigNoz e ingerisce |
| `GET` | `/api/clusters?start&end&q&severity&service&sort=count\|recent` | cluster aggregati nell'intervallo (dal DB locale) |
| `GET` | `/api/clusters/:id?start&end&limit` | dettaglio + log di esempio |
| `DELETE` | `/api/clusters/:id` | elimina cluster e relativi log |
| `GET` | `/api/meta` | servizi/severità presenti, statistiche DB, ultimo fetch |

`extraFilter` accetta un'espressione aggiuntiva in sintassi SigNoz v5 (es. `body CONTAINS 'timeout'`), concatenata in AND.

## SigNoz API: v5 e fallback v4

Il client (`lib/signoz.js`) usa `POST /api/v5/query_range` con `requestType: "raw"` e filtro a espressione — il formato attuale documentato da SigNoz. Con `SIGNOZ_API_VERSION=auto` (default), se l'endpoint v5 non esiste (installazioni self-hosted più vecchie) ripiega automaticamente su `/api/v4/query_range` col formato `builderQueries`. La paginazione usa `offset`/`limit` ordinando per `timestamp, id` desc, fino a `MAX_LOGS_PER_FETCH`.

## Struttura

```
server.js              Express: statici + API
lib/config.js          configurazione (.env)
lib/signoz.js          client query_range (v5 + fallback v4, paginazione)
lib/clustering.js      masking, fingerprint, merge fuzzy
lib/ingest.js          pipeline fetch → cluster → DB
lib/db.js              SQLite (better-sqlite3)
public/index.html      frontend (vanilla, un file)
scripts/fetch-cli.js   scriptino da terminale
test/clustering.test.js  npm test
test/mock-signoz.js      npm run mock
```
