# catAlog

[![CI](https://github.com/InstanceOfGio/catAlog/actions/workflows/ci.yml/badge.svg)](https://github.com/InstanceOfGio/catAlog/actions/workflows/ci.yml)

A small TypeScript service (Node backend + frontend) that pulls logs from SigNoz, groups similar ones into clusters and catalogs them in a local SQLite DB. Built to answer the question: "what errors is a given service throwing, and how many of each?"

The log source is **pluggable**: SigNoz is the default, but the clustering/catalog engine works on a normalized, source-agnostic log shape, so other sources plug in behind the same interface (there's also an offline JSONL **file** source — see [Log sources](#log-sources)).

Example default query: `service.name IN ('my-service') AND severity_text NOT IN ('INFO', 'DEBUG', '')`.

![catAlog UI](docs/screenshot.png)

## Setup

Requires Node 18+.

```bash
npm install
cp .env.example .env
# edit .env: set SIGNOZ_BASE_URL and SIGNOZ_API_KEY
npm run dev                    # dev: tsx watch → http://localhost:3199
# or: npm run build && npm start   # compiled: dist/ → node
```

The backend is TypeScript (`src/`), compiled to `dist/` with `tsc`. `npm run typecheck` runs the compiler without emitting.

The UI is a separate npm project in `frontend/` (React + Vite). Install and build it once and `npm start` serves it:

```bash
npm run web:install            # npm install inside frontend/
npm run web:build              # → frontend/dist, served by Express
npm run web:dev                # UI dev server on :5199, proxies /api to :3199
```

Without a frontend build the server falls back to `public/index.html`, a dependency-free single-file UI — so a fresh clone always has something to open. See [Frontend](#frontend).

### Environments (targeting several SigNoz installations)

One instance can catalog logs from more than one SigNoz — dev, staging, prod. Declare the ids, then configure each one with prefixed variables:

```bash
SIGNOZ_ENVIRONMENTS=prod,staging          # order of the UI dropdown; the first is the default
SIGNOZ_PROD_BASE_URL=https://signoz.prod.example.com
SIGNOZ_PROD_API_KEY=…
SIGNOZ_PROD_LABEL=Production              # optional, defaults to the id
SIGNOZ_STAGING_BASE_URL=https://signoz.staging.example.com
SIGNOZ_STAGING_API_KEY=…
```

The prefix is the id upper-cased with non-alphanumerics replaced (`pre-prod` → `SIGNOZ_PRE_PROD_*`); `_API_VERSION` and `_TRACE_URL` can also be overridden per environment and otherwise fall back to the global values. One variable per field rather than a single JSON blob, because that is what makes a Kubernetes Secret (`envFrom: secretRef`) usable without escaping anything. A declared id with no `_BASE_URL` fails at startup instead of becoming a dropdown entry that 401s on every fetch.

Leaving `SIGNOZ_ENVIRONMENTS` empty keeps the single-environment shorthand: a bare `SIGNOZ_BASE_URL`/`SIGNOZ_API_KEY` becomes one environment called `default`.

**Clusters are namespaced per environment.** The fingerprint is `sha1(environment | severity | service | template)` and fuzzy merging never crosses an environment, so the same error in prod and in staging stays two clusters with two counts — otherwise staging noise would inflate production numbers. The dedup key on ingest is scoped the same way, since two installations can hand out the same log id. Every read (`/api/clusters`, `/api/digest`, `/api/trends`) takes an optional `environment` filter; omitting it means the whole catalog, and each cluster carries its own `environment` in the response. Trace deep-links resolve per environment too — a staging cluster links into staging's SigNoz.

Upgrading an existing catalog needs no migration step and re-clusters nothing: the added columns default to `default`, which is the one environment id whose fingerprint namespace is empty — exactly what hashes computed before this feature used.

### Auth

One middleware (`src/lib/auth.ts`) guards the UI and the whole API, with two kinds of credential: **HTTP Basic** for people and **API keys** for scripts. It runs before body parsing and before static files, so an unauthenticated request never reaches a route.

**Basic**, for the browser — two env vars, no login page:

```bash
AUTH_USER=gio
AUTH_PASSWORD=$(openssl rand -base64 24)   # long and random, not a chosen word
AUTH_REALM=cat a log                         # shown in the browser prompt
```

The 401 carries `WWW-Authenticate`, so the browser shows its own credentials prompt and repeats them on every request; `curl -u user:password …` works the same way. Credentials are compared with `crypto.timingSafeEqual` over SHA-256 digests — constant-time and length-independent — and both halves are always compared, so timing cannot reveal that the username alone was right. The 401 body never says which half was wrong. Setting only one of the two vars is a startup error rather than a silently open app.

**API keys**, for machines — these are _not_ configured in `.env`. They are minted into the catalog DB, so they can be issued and revoked individually without a restart and without editing config:

```bash
npm run key -- create "ci-pipeline"     # prints the key once
npm run key -- list
npm run key -- revoke 3                 # by id, display prefix, or the key itself
```

Clients send them as `X-API-Key: slc_…` or `Authorization: Bearer slc_…`. Only the SHA-256 digest is stored, so a leaked catalog file leaks no usable keys and `create` is the one moment the key exists in readable form. Each key is 256 bits of `crypto.randomBytes`, which is why a plain digest is the right store: bcrypt/argon2 exist to slow brute force against low-entropy _human_ passwords and buy nothing against a random 256-bit value. The store is queried per request, so `revoke` bites on the next call; `last_used_at` shows in `key list` which keys are still in use.

Requests presenting a key are decided on that key alone: a bad key is a flat 401 with no `WWW-Authenticate`, so a script gets an error instead of a browser prompt, and valid Basic credentials do not rescue it. Minting the first key is also what closes the door when `AUTH_USER` is unset — with no Basic credentials and no active key, the app is open and says so at startup.

Running in Docker, the CLI has to reach the DB inside the volume:

```bash
docker compose exec catalog node dist/cli/apikey.js create ci
docker compose exec catalog node dist/cli/apikey.js list
```

`GET /api/livez` is the one endpoint outside the gate. It answers `{"ok":true}` and nothing else, because container and Kubernetes probes need a status code they can trust: a `httpGet` probe treats anything outside 200–399 as a failure, so probing an authenticated endpoint would restart a perfectly healthy pod. `/api/health` stays behind auth precisely because it names the SigNoz hosts.

> **Basic auth and API keys travel base64-encoded, not encrypted** — readable by anyone on the network path, on every request. Use them over HTTPS or on localhost only. The app also has no rate limiting on failed attempts and no logout (the browser caches Basic credentials until it is closed). Terminate TLS in front of it: an Ingress in Kubernetes (see [Kubernetes](#kubernetes)), or any reverse proxy elsewhere.

### Docker

A published image is available on GitHub Container Registry:

```bash
docker run -d --init -p 3199:3199 --env-file .env \
  -v catalog-data:/app/data \
  ghcr.io/instanceofgio/catalog:latest
```

Or build and run locally with Compose (needs a `.env`, see above):

```bash
docker compose up --build     # → http://localhost:3199, bound to 127.0.0.1
```

Compose publishes the app as `127.0.0.1:3199` so it is not reachable from outside the host by default; the plain `docker run` above uses `-p 3199:3199`, so add the `127.0.0.1:` prefix there too unless something else is fronting it.

The image is a multi-stage build on `node:22-bookworm-slim` (Debian, not Alpine: `better-sqlite3` is a native module and the musl prebuilds are missing), runs as the unprivileged `node` user, and healthchecks `/api/livez` — the unauthenticated endpoint, so no credentials are baked into the image. The SQLite catalog lives in `/app/data` — mount a volume there or it disappears with the container. `.github/workflows/docker.yml` builds the image on every PR and pushes it (tags: `latest`, `main`, `sha-…`, plus semver tags for `v*` releases) on pushes to `main`.

### Kubernetes

`deploy/k8s/` holds a `kustomize` bundle: ConfigMap + Secret template, headless Service, StatefulSet, Ingress.

```bash
kubectl create secret generic catalog-secrets \
  --from-literal=SIGNOZ_PROD_API_KEY=… \
  --from-literal=SIGNOZ_STAGING_API_KEY=… \
  --from-literal=AUTH_USER=gio \
  --from-literal=AUTH_PASSWORD="$(openssl rand -base64 24)"
kubectl apply -k deploy/k8s
kubectl exec sts/catalog -- node dist/cli/apikey.js create ci   # mint an API key
```

The environment list lives in the ConfigMap and the keys in the Secret, one variable each — which is the whole reason the environment config is prefixed variables rather than a JSON blob.

Three constraints are worth stating plainly, because they follow from SQLite having a **single writer**:

- **`replicas: 1`, and a StatefulSet rather than a Deployment.** Two pods on one volume corrupt the catalog, and a rolling update would briefly run exactly that. Scaling out is not a config change — it needs Postgres instead of SQLite. There is no HPA for the same reason.
- **`ReadWriteOnce` block storage.** Never NFS or any `ReadWriteMany` volume: SQLite in WAL mode corrupts on network filesystems. Never `emptyDir` either — the catalog would vanish on restart.
- **A few seconds of downtime on deploy**, since the new pod cannot mount the RWO volume until the old one releases it. Fine for a tool like this, but it is not zero-downtime.

The rest is unremarkable: probes hit `/api/livez` (see [Auth](#auth) for why that endpoint exists), the pod runs as uid 1000 with `readOnlyRootFilesystem` — the only writes go to `/app/data` — and `fsGroup: 1000` makes the volume writable by it. TLS terminates at the Ingress via cert-manager; the app keeps its own auth as a second layer, so a request arriving through a port-forward or another namespace still has to authenticate. With SigNoz in the same cluster, point the environments at its Service DNS (`http://signoz-query-service.signoz.svc.cluster.local:8080`) and the traffic never leaves the cluster.

### Tests & quality

Unit tests use Node's built-in test runner via `tsx` (no extra runtime deps) and live in `test/`:

```bash
npm test          # clustering, SigNoz client, auth, insights + SQL integration
npm run typecheck # tsc --noEmit (checks source + tests)
npm run lint      # ESLint (flat config + typescript-eslint)
npm run format    # Prettier --write  (format:check to verify only)
npm run web:lint  # ESLint inside frontend/ (React-aware config)
```

The UI has no unit tests yet: `frontend/` is checked by typecheck, lint and build. Prettier at the repo root formats `frontend/src` too, so both projects share one code style.

They cover the clustering core (masking, fingerprint, similarity, fuzzy-merge, the `Clusterer`) and the SigNoz client's pure functions (`buildExpression`, `toMs`, `normalizeRow`, `extractServiceNames`, ns-timestamp conversion), plus `fetchLogs`/`fetchServices` with dependency-injected HTTP — so nothing hits the network. The auth layer is covered too: header parsing for both schemes, constant-time comparison, key generation and digests, the 401 challenge, revoked keys, and the half-configured-credentials guard. `test/insights.test.ts` covers digest shaping and trend classification as pure functions, and `test/catalog-queries.test.ts` runs the aggregate SQL against a real temporary SQLite file (seeded with two services over two days) — a `GROUP BY` with correlated subqueries is exactly the kind of thing that returns a plausible wrong number. [GitHub Actions](.github/workflows/ci.yml) runs typecheck, lint, format check, tests and build on Node 20 and 22 for every push and PR, plus a separate `frontend` job that typechecks, lints and builds the UI.

The API key is created in SigNoz: on recent versions under **Settings → Service Accounts → (create account) → Keys tab**; on older versions under **Settings → API Keys**. It is sent in the `SIGNOZ-API-KEY` header.

### Which service(s) to catalog

Nothing is hard-coded and there are no env defaults for the query scope — you pick it in the UI on every fetch. The **Service** dropdown lists the services SigNoz knows about (see [Discovering services](#discovering-services)) plus _All services_, so you don't have to know their names by heart. The severity chips (`trace debug info warn error fatal`) pick what is **excluded** from the fetch: an excluded level is never even requested from the source.

## Usage

Everything is driven from the web UI (`npm start`): pick the interval (preset or from/to), the **service** (a dropdown populated from SigNoz, or _All services_) and the severities to exclude, then **Raccogli**. The catalog below shows the patterns sorted by occurrences; click one to see full sample logs (body + attributes), copy the latest event as JSON, or delete the pattern. The _Service_ dropdown drives both what you fetch and how the local view is filtered (choose _All services_ for everything); a severity dropdown and a search box further filter the local catalog. Search and time filters work on the local DB, so you can re-inspect already-downloaded periods without hitting SigNoz.

The same patterns can be read three ways — **righe** (collapsible rows, the on-call default), **card** (triage and summary) and **tabella** (ranking by occurrences) — and the whole UI has a light theme and a compact density. See [Frontend](#frontend).

Each cluster row and each sample log exposes a **`trace ↗` deep-link** that opens the corresponding trace in SigNoz (see [Trace deep-links](#trace-deep-links)).

**Demo without a real SigNoz**: run `npm run mock` (a fake SigNoz on `:4319` serving synthetic, clusterable logs across several services), then in another terminal point the app at it — `SIGNOZ_BASE_URL=http://localhost:4319 npm run dev` — and Fetch as usual. Or skip SigNoz entirely with the **file** source (see [Log sources](#log-sources)).

## Log sources

The log source is **pluggable**. Everything downstream — clustering, the catalog, the whole API — works on a normalized `NormalizedLog` shape, so it never depends on where logs come from. A source implements the `LogSource` interface (`src/lib/sources/`): a required `fetchLogs`, plus two **optional** capabilities — `listServices` (to populate the Service picker) and `traceUrlFor` (trace deep-links). A source that can't provide a capability simply omits it, and the UI degrades (no picker entries / no trace links).

Pick the active source with `LOG_SOURCE` (default `signoz`):

- **`signoz`** — the SigNoz client (`src/lib/signoz.ts`); all three capabilities.
- **`file`** — a local JSONL/NDJSON file (`LOG_FILE_PATH`), for an **offline demo with no SigNoz**. It _can_ list services (by scanning the file) but has no trace deep-links (there's no UI to open). Generate a sample and run:

  ```bash
  npm run sample                 # writes ./data/sample.jsonl (timestamps within the last hour)
  LOG_SOURCE=file LOG_FILE_PATH=./data/sample.jsonl npm run dev
  ```

Each ingested log records which source produced it (the `source` column on `logs`). A JSONL line is one JSON object; field names are matched forgivingly (`time`/`timestamp`/`ts`, `level`/`severity`, `service`/`service.name`, `message`/`msg`/`body`) and anything else is kept as attributes:

```json
{
  "time": "2026-07-24T10:15:03Z",
  "level": "error",
  "service": "api",
  "message": "connection refused",
  "trace_id": "abc"
}
```

## Discovering services

You are not limited to one service. On startup the UI makes a **single call** — `GET /api/discover` — which asks SigNoz for its service list via `POST /api/v2/services` (the same endpoint the SigNoz UI's _Services_ page uses). The result populates the **Service** dropdown (which drives both fetching and view filtering — pick one, or _All services_), unioned with whatever is already in your local catalog. If the call fails (unreachable SigNoz, wrong key), the dropdown degrades to the services already in the catalog. Severities are a fixed, known set (`FATAL ERROR WARN INFO DEBUG TRACE`) and are never queried from SigNoz.

## Trace deep-links

`src/lib/signoz.ts` captures `trace_id` (and `span_id`) into each log's attributes when SigNoz provides them. The UI turns the latest trace of a cluster — and the trace of every sample — into a link to SigNoz. (Sources without a `traceUrlFor` capability, like the file source, simply show no trace links.)

The link is built from a template so it works across SigNoz versions:

```bash
SIGNOZ_TRACE_URL={base}/trace/{traceId}
```

`{base}` is replaced with `SIGNOZ_BASE_URL` and `{traceId}` with the trace id. If your SigNoz uses a different trace path, copy it once from your instance and set `SIGNOZ_TRACE_URL` accordingly.

## How clustering works

The goal is to turn thousands of near-identical log lines into a handful of **clusters** — each a "template" with a running count — so _"what errors is this service throwing, and how many of each?"_ has a short answer. Two logs that differ only in variable parts (ids, timestamps, durations) must land in the same cluster. The engine lives in `src/lib/clustering.ts` and is [Drain](https://github.com/logpai/Drain3)-inspired.

Each incoming log goes through four steps, in order:

1. **Extraction** — if the body is JSON, the most likely "message" field is pulled out (`message`, `msg`, `error`, `err.message`, first line of `stack`, …) instead of hashing the whole blob; a JSON object with none of those falls back to its sorted key names (`json{code,path,status}`). Plain text passes through. The analyzed text is capped at `MAX_BODY_CHARS` (default 4000).
2. **Masking** — variable parts become _typed_ placeholders: uuid → `‹uuid›`, numbers → `‹num›`, ISO/clock timestamps → `‹ts›`, ip(:port) → `‹ip›`, long hex → `‹hex›`, base64 → `‹b64›`, durations like `154ms` → `‹dur›`, URL query strings → `?‹qs›`, email → `‹email›`. The masked text, split into tokens, is the log's **template**. Logs identical except for their ids collapse to the same template right here.
3. **Fingerprint** — `sha1(severity | service | template)`. If that fingerprint has been seen before, the log joins its cluster via an O(1) map lookup — the fast path the vast majority of logs take.
4. **Fuzzy merge** — a genuinely new fingerprint is compared token-by-token against existing clusters of the _same severity + service_ and similar length. The score counts matching positions (any two placeholders match each other); if it clears `SIM_THRESHOLD` (default 0.72) the log joins that cluster and the positions that differ are generalized to `‹*›`. Otherwise a new cluster is born.

**Worked example** (both `ERROR`, service `bs-orders`):

```
"Connection to db-primary refused after 120ms"  → Connection to db-primary refused after ‹dur›
"Connection to db-replica refused after 95ms"   → Connection to db-replica refused after ‹dur›
```

Same length, one differing token out of six → similarity ≈ 0.83 ≥ 0.72, so they merge into a single cluster with the template `Connection to ‹*› refused after ‹dur›`.

Every fingerprint a cluster absorbs is stored as an **alias** (`cluster_fingerprints`), so the next occurrence of any already-seen variant hits the O(1) exact path instead of re-running the fuzzy scan.

**Tuning**: if clusters that should be one stay split, lower `SIM_THRESHOLD` (e.g. 0.6); if distinct errors get merged, raise it (e.g. 0.85). The threshold only affects future logs. The whole pipeline is unit-tested in `test/clustering.test.ts`.

## Data and dedup

Everything lives in SQLite (`data/catalog.db`, WAL): tables `clusters`, `cluster_fingerprints` (aliases), `logs`, `fetch_runs` (download history). Each log is deduplicated on the SigNoz id (`INSERT OR IGNORE`), so re-fetching overlapping intervals does not inflate the counts. The stored body is truncated to `MAX_STORED_BODY_CHARS` (default 20000).

## API

| Method   | Path                                                            | Description                                                                                                                           |
| -------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `POST`   | `/api/fetch`                                                    | body `{ start, end, services[], excludeSeverities[], extraFilter?, maxLogs? }` (epoch ms) → fetch from the active source and ingest   |
| `GET`    | `/api/discover?start&end`                                       | `{ services }` — the active source's service list (if it can list them) unioned with the local catalog, for the Service dropdown      |
| `GET`    | `/api/clusters?start&end&q&severity&service&sort=count\|recent` | clusters aggregated over the interval (from the local DB)                                                                             |
| `GET`    | `/api/clusters/:id?start&end&limit`                             | detail + sample logs                                                                                                                  |
| `GET`    | `/api/clusters/:id/latest?start&end`                            | the single most recent log of a cluster, enriched with `source` + trace deep-link — ready to extract and reuse (defaults to all-time) |
| `DELETE` | `/api/clusters/:id`                                             | delete cluster and its logs                                                                                                           |
| `GET`    | `/api/meta`                                                     | services/severities present, DB stats, last fetch, the active `source`, and the trace-link template (empty if unsupported)            |
| `GET`    | `/api/digest?hours\|start&end&service&top&maxBody`              | one-shot state of the interval: totals, per-severity and per-service breakdowns, top clusters with a truncated sample each            |
| `GET`    | `/api/trends?hours\|start&end&service&top&factor&minDelta`      | the interval versus the one before it, split into `new` / `spiking` / `resolved` clusters                                             |

`extraFilter` is an opaque, per-source filter passthrough: the SigNoz source treats it as a v5 expression (e.g. `body CONTAINS 'timeout'`) AND-ed to the query; the file source treats it as a case-insensitive substring match on the body. `services` and `excludeSeverities` are the source-neutral filters understood by every source.

## Pre-aggregated views (`/api/digest`, `/api/trends`)

The endpoints above return rows; these two return answers. They exist for callers that pay per token — an LLM agent, or a scheduled report — which would otherwise call `/api/clusters` and then `/api/clusters/:id` once per row, and pull 20k-char bodies to look at the first line.

```bash
curl -s '…/api/trends?hours=24&minDelta=3' | jq         # what changed since yesterday
curl -s '…/api/digest?hours=24&top=10&maxBody=200' | jq # where the volume is right now
```

`?hours=24` is the short form (a caller rarely has epoch ms to hand); explicit `start`/`end` still win, and windows are capped at 90 days. Conventions shared by both, all aimed at the same problem:

- **Timestamps come in both forms.** `start`/`end` in epoch ms next to `from`/`to` in ISO 8601 — an LLM reasons about `2026-07-30T08:00:00Z`, not `1785398400000`.
- **Nothing is cut silently.** `truncated` says whether a bucket was capped and how much exists (`{ clusters: true, shown: 10, total: 87 }`), so "that is all there is" and "that is all you were shown" stay distinguishable. `/api/clusters` still caps at 1000 without saying so; these do not.
- **Samples are truncated in SQL** via `maxBody` (default 200, floor 40, ceiling 2000), so a digest never carries a 20k-char body.
- **`fingerprint` is exposed** — the sha1 the clusterer derives from severity, service and the masked template. It is stable across catalogs and rebuilds, unlike row ids, so it is what a report should quote. `/api/clusters/:id`, `…/latest` and `DELETE` therefore accept **either** a numeric id **or** a fingerprint (full, or a prefix of ≥ 8 hex chars): `GET /api/clusters/6f8eeefa`.
- **`share`** is each cluster's fraction of the logs in range, rounded to 3 decimals — enough to tell signal from noise without doing arithmetic.

`/api/trends` compares `[start, end]` with the window of the same length immediately before it (ending at `start - 1`, so a log on the boundary is never counted twice) and sorts every cluster into one bucket:

| Bucket     | Rule                                                              |
| ---------- | ----------------------------------------------------------------- |
| `new`      | present now, absent in the baseline                               |
| `spiking`  | `count ≥ baseline × factor` **and** `count − baseline ≥ minDelta` |
| `resolved` | present in the baseline, absent now                               |
| `stable`   | everything else — a count, not a list                             |

Both spike conditions must hold, and that is the point: a factor alone promotes 1 → 3 occurrences (noise), a delta alone flags anything already high-volume. Defaults are `factor=2`, `minDelta=5`, and both are echoed back in `thresholds` so a caller can see what it was judged by.

The split across modules follows the same line: SQL in `src/lib/db.ts` (`digest`, `trendCounts` — four aggregate queries and one two-window pass, no N+1), shaping and classification in `src/lib/insights.ts` (pure, hence directly unit-tested), HTTP in `src/server.ts`.

## SigNoz API: v5 with v4 fallback

The client (`src/lib/signoz.ts`) uses `POST /api/v5/query_range` with `requestType: "raw"` and an expression filter — the current documented SigNoz format. With `SIGNOZ_API_VERSION=auto` (default), if the v5 endpoint does not exist (older self-hosted installs) it automatically falls back to `/api/v4/query_range` with the `builderQueries` format. Pagination uses `offset`/`limit` ordered by `timestamp, id` desc, up to `MAX_LOGS_PER_FETCH`.

## Frontend

`frontend/` is a React + Vite app built on the **cat a log design system**, kept as a separate npm project with its own lockfile, ESLint config and CI job — a UI failure is reported as a UI failure, not as a backend one.

**Design tokens are the contract.** `src/styles/tokens.css` is copied verbatim from the design system: cold neutrals for the frame, colour reserved for the six severity levels and a single accent, three radii (3px chips, 5px controls, 8px cards), a 4px spacing grid, and `--row-py` / `--row-fs` as the two metrics density changes. Components read those variables and never hardcode a colour or a radius, so light theme and compact density come for free. Theme and density are `data-theme` / `data-density` attributes on `<html>`, set before first paint by an inline script so a light-theme user never sees a dark flash.

Two typefaces, one rule: **IBM Plex Sans** for the UI, **IBM Plex Mono** for anything that came out of a machine — messages, service names, ids, and every number. Counts are always mono with `tabular-nums`, so digits line up in a column. Icons are Lucide at `strokeWidth={1.5}`, one family, never an emoji; a status marker is a filled shape coloured by severity, not an icon.

The three treatments of an aggregated group are three components over one props shape (`patterns/group.ts`): `GroupRows` (variant A — collapsible rows, vertical scanning, expansion in place), `GroupCards` (variant B — triage, the count as the figure) and `GroupTable` (variant C — ranking and comparison). Expanding any of them mounts the same `GroupDetail`, which loads that pattern's sample logs on demand rather than with the list.

**API types come from the backend.** `src/lib/types.ts` imports `ClusterInRangeRow`, `Digest`, `Trends` and friends straight from `../../../src/types` as type-only imports: nothing from the server reaches the bundle, but renaming a field in `src/types.ts` breaks the UI build, which is the point. All HTTP lives in `src/lib/api.ts`; components get typed data or an `ApiError` and never see a `Response`.

UI copy is Italian (the design system is written in Italian) and lives entirely in `src/lib/copy.ts`; numbers and dates go through `src/lib/format.ts`, which pins one locale (`it-IT`) — so the thousands separator the design system asks for is one constant, and translating the app means writing a second copy object. Code, comments and API field names stay English.

One deliberate gap: the design system's **volume timeline** is not implemented as a timeline. The API exposes per-severity totals for a window, not per-time-bucket counts, so the summary shows a per-severity volume breakdown instead. Drawing a curve would mean inventing the buckets. A real timeline needs a histogram endpoint on the backend.

```
frontend/index.html            Vite entry; sets theme/density before first paint
frontend/vite.config.ts        dev server on :5199, proxies /api to :3199
frontend/src/main.tsx          React root
frontend/src/App.tsx           layout + which empty/error state applies
frontend/src/styles/tokens.css design-system tokens (verbatim) — the contract
frontend/src/styles/global.css frame rules, fonts, focus ring, keyframes
frontend/src/lib/              api client, API types, copy, formatters, severity, presets
frontend/src/hooks/            useCatalog (all state), useAppearance, useDebounced
frontend/src/components/       primitives: Button Chip Field Panel Severity Template …
frontend/src/patterns/         TopBar Controls Toolbar Group{Rows,Cards,Table} Summary
frontend/src/states/           loading / empty / error / warning states
```

## Structure

```
src/server.ts             Express: static files + API
src/types.ts              shared types (source/DB boundaries, DTOs)
src/lib/config.ts         configuration (.env)
src/lib/auth.ts           auth gate: HTTP Basic (AUTH_*) + hashed API keys
src/cli/apikey.ts         API-key CLI: create / list / revoke (npm run key)
src/lib/sources/          log-source adapters — index.ts (registry), signoz.ts, file.ts
src/lib/signoz.ts         SigNoz query_range client (v5 + v4 fallback) + /api/v2/services
src/lib/clustering.ts     masking, fingerprint, fuzzy merge
src/lib/insights.ts       digest/trends shaping + new/spiking/resolved classification
src/lib/ingest.ts         fetch (active source) → cluster → DB pipeline
src/lib/db.ts             SQLite (better-sqlite3)
frontend/                 React + Vite UI on the design system (see Frontend)
public/index.html         fallback UI (vanilla, single file, no build step)
scripts/gen-sample-logs.ts  sample JSONL generator for the file source (npm run sample)
test/*.test.ts            unit tests (Node test runner via tsx)
test/mock-signoz.ts       fake SigNoz for `npm run mock`
docs/                     screenshots and other README assets
Dockerfile                multi-stage image (build → slim runtime, non-root)
docker-compose.yml        local run: app + volume, plus an opt-in `caddy` profile
Caddyfile                 reverse proxy: TLS + basic auth for browsers, keys pass through
dist/                     compiled output (tsc) — gitignored
```
