# --- Web stage: build the React UI --------------------------------------------
# Kept separate from the server build so the frontend's devDependencies (Vite, React
# types, ESLint) never reach the runtime image. src/types.ts is copied one level up
# because the UI imports the API types from it — type-only, erased by the build.
FROM node:22-bookworm-slim AS web
WORKDIR /build/frontend

COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci

COPY src/types.ts /build/src/types.ts
COPY frontend ./
RUN npm run build

# --- Build stage: compile TypeScript, install production deps -----------------
FROM node:22-bookworm-slim AS builder
WORKDIR /app

# better-sqlite3 ships prebuilt binaries for this platform; the toolchain is the
# fallback so a missing prebuild compiles instead of failing the build.
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build

# Drop devDependencies from the tree that gets copied into the runtime image.
RUN npm prune --omit=dev

# --- Runtime stage ------------------------------------------------------------
FROM node:22-bookworm-slim
WORKDIR /app

ENV NODE_ENV=production \
    PORT=3199 \
    DB_PATH=/app/data/catalog.db

COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY --from=web /build/frontend/dist ./frontend/dist
# The dependency-free UI, still served if frontend/dist is ever missing.
COPY public ./public
COPY package.json ./

# The SQLite file lives here; owned by `node` so the unprivileged user can
# create the DB and its WAL/SHM sidecars. Mount a volume to persist it.
RUN mkdir -p /app/data && chown -R node:node /app/data
VOLUME ["/app/data"]

USER node
EXPOSE 3199

# /api/livez is the one endpoint outside the auth gate, and it answers with nothing but
# {"ok":true} — so no credentials are baked into the image and the check works whether
# auth is on or off. Same endpoint the Kubernetes probes use (see deploy/k8s/).
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3199)+'/api/livez').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "dist/server.js"]
