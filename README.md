# Trunk

Trunk is the backend for the RaceEngineer system. It is a polyglot monorepo: language projects live as sibling directories, orchestrated by a thin root.

## Repository Topology

```
Trunk/
├── package.json          ← root orchestrator (npm workspaces; no app deps)
├── tsconfig.base.json    ← shared TS compiler options
├── db/
│   └── migrations/       ← top-level shared DB resource (owned by the API)
├── docs/
│   └── plan/             ← design/plan documents (local only, git-ignored)
├── api/                  ← trunk-api (Fastify/TypeScript)
│   ├── package.json      ← app deps + #app/#core/#features import aliases
│   ├── tsconfig.json     ← extends ../tsconfig.base.json
│   ├── vitest.config.ts
│   └── src/
│       ├── index.ts      ← local server entry point
│       ├── app.ts        ← Fastify app factory (buildApp)
│       ├── core/         ← config, auth, types (API-internal, not shared)
│       └── features/     ← one directory per feature (plugin + service + provider)
└── shared/               ← @trunk/contracts — cross-project schemas
    ├── package.json
    └── src/index.ts      ← contract exports (the seam other projects match by test)
```

**Projects**

- **`api/`** — the Fastify HTTP API (TypeScript). All application code lives here.
- **`shared/`** — the only cross-project TypeScript seam: schemas/contracts that future non-TS projects match by test rather than by import.

Future services (e.g. a background worker) become new sibling directories — no layout change required.

## Development

All commands run from the repo root and delegate into the appropriate workspace:

```sh
npm install          # install + link workspaces
npm run dev          # run the API with hot reload (tsx watch)
npm run dev:clean    # stop existing Trunk API processes, then run with hot reload
npm run dev:local-auth:clean # stop existing API processes, then run auth-enabled dev
npm run typecheck    # typecheck all workspaces
npm test             # run tests in all workspaces
npm run build        # build all workspaces
```

For the API + Go worker race-session extraction workflow, see [Race Session Evidence System](docs/race-session-evidence.md).

For cross-system architecture and current progress across RaceEngineer, its Swift
packages, and Trunk, see the [RaceEngineer System Roadmap](docs/system-roadmap.md).

To target the API directly: `npm run <script> --workspace api`.

## Conventions

- **Result types** for error handling (`{ ok: true, data } | { ok: false, error }`) — see `api/src/core/types/result.ts`
- **Feature pattern**: each feature is a Fastify plugin + service factory + provider interface + test fake — see `api/src/features/realtime-credentials/`
- **Feature organization**: a feature starts as a flat folder; when it gains a second concern (e.g. persistence), it graduates to role subdirectories — `types/` for contracts (interfaces, records, error unions), `stores/` for persistence adapters (impl + fake), orchestration (service/plugin/consumers) at the feature root — see `api/src/features/race-sessions/`
- **Import aliases**: `#app`, `#core/*`, `#features/*` map into `api/src/`
- **Naming**: kebab-case files/dirs, camelCase functions, PascalCase types

## Configuration

Config is layered, validated once by the zod schema in `api/src/core/config.ts`:

```
schema defaults  <  api/config/development.ts  <  env vars  <  secrets (keychain → env)
```

- **`api/config/development.ts`** — committed, non-secret dev defaults (local infra URLs, ports, Gemini constants)
- **env vars** — secrets (`GEMINI_API_KEY`, `S3_*`) sourced from the macOS Keychain, plus per-shell overrides; see [docs/SECRETS.md](docs/SECRETS.md) and [scripts/secrets.zsh](scripts/secrets.zsh)
- If the database is unreachable at boot, the API warns and continues with in-memory stores — `docker compose up -d` enables persistence
