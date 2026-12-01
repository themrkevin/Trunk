# Race Session Evidence System

This guide covers the Trunk API and Go worker that extract telemetry evidence from `.race` recordings. It assumes the recording has already been uploaded to S3; upload/ingestion from RaceEngineer is a separate system.

## Flow

1. The client sends a user-scoped S3 object key to `POST /v1/race-sessions/resolve`.
2. The API checks the caller's `u/{userId}/races/` prefix, reads and hashes the object, stores a session/job in Postgres, and enqueues it in Redis.
3. The Go worker reads the job, downloads the object, verifies its SHA-256, extracts telemetry and corner evidence, and publishes a result to Redis.
4. The API validates the result against `@trunk/contracts`, persists it to Postgres, and acknowledges the Redis result.
5. The client polls the job and fetches the completed session by content hash.

The API is the only Postgres writer. The worker does not call the API over HTTP.

## Prerequisites

- Go toolchain installed.
- Node.js dependencies installed with `npm install`.
- Docker available for local Postgres and Redis.
- The Trunk development secrets present in the macOS login Keychain item used by `scripts/secrets.zsh`. The loader requires `GEMINI_API_KEY`, `S3_ACCESS_KEY`, and `S3_SECRET`.
- AWS credentials with access to the configured development bucket. The default bucket and region are in `api/config/development.ts`; `S3_BUCKET` and `S3_REGION` can override them.

The worker reads `REDIS_URL`, `S3_REGION`, and `S3_BUCKET`. S3 credentials are optional if the AWS SDK credential chain is configured; otherwise set `S3_ACCESS_KEY` and `S3_SECRET` together.

## Start Locally

From the Trunk repository root, start the local infrastructure:

```sh
docker compose up -d
docker compose ps
```

Start the API in one terminal:

```sh
npm run dev
```

Start the worker in another terminal:

```sh
npm run worker:dev
```

The worker command sources `scripts/secrets.zsh`, defaults Redis to `redis://localhost:6379`, and uses the development S3 region and bucket unless overridden. For example:

```sh
REDIS_URL=redis://127.0.0.1:6379 npm run worker:dev
```

If Docker reports healthy containers but host connections to ports `5432` or `6379` time out, the Docker Desktop port forward may be unavailable in that environment. Use a reachable local tunnel and override `DATABASE_URL` / `REDIS_URL` for the API and worker rather than assuming a healthy container is reachable from the host.

Wait for the API log `Database migrations applied.` and the worker log `race extraction worker started`. If migrations fail, the API deliberately falls back to in-memory storage; a successful HTTP response in that mode is not proof of durable Postgres persistence. Check `docker compose ps` and the API log before testing.

## Upload a Recording

The API does not upload bytes or list the bucket. Upload the `.race` file through the S3 console or another authorized upload tool. For local development, the key must be under the authenticated user's prefix:

```text
u/local-development-user/races/<uuid>.race
```

Generate a UUID on macOS with:

```sh
uuidgen | tr '[:upper:]' '[:lower:]'
```

Use the UUID as the object filename, with the `.race` extension, and retain the complete key for the resolve request. Bucket default encryption (SSE-S3) applies to uploaded objects; keep public access blocked.

A local golden fixture can be copied into `worker/testdata/` with `sh scripts/fetch-fixtures.sh`. That binary is git-ignored. Upload a copy to S3 under a fresh UUID key for each non-deduplicated test.

## Resolve and Poll

In Postman, create a `POST` request to:

```text
http://127.0.0.1:3000/v1/race-sessions/resolve
```

Set `Content-Type: application/json` and use this body, replacing the key with the exact uploaded key:

```json
{
  "blobKey": "u/local-development-user/races/<uuid>.race"
}
```

The local development authenticator is disabled by default, so no Authorization header is needed. With authentication enabled, send the configured Bearer token.

Expected responses:

- `202 Accepted`: new or in-flight extraction; response contains `jobId` and `statusUrl`.
- `200 OK`: an already-completed session with the same per-user content hash.
- `400`, `401`, or `404`: invalid key/body, authentication failure, or missing/unowned S3 object.
- `502`: enqueue or blob-service failure.

For a `202`, issue a `GET` to the returned `statusUrl`, prefixed with `http://127.0.0.1:3000`, until status is `completed` or `failed`. On completion, fetch:

```text
GET http://127.0.0.1:3000/v1/race-sessions/<contentHash>
```

A simple terminal equivalent is:

```sh
curl -i http://127.0.0.1:3000/v1/race-sessions/resolve \
  -H 'Content-Type: application/json' \
  -d '{"blobKey":"u/local-development-user/races/<uuid>.race"}'
```

## Verify Postgres

For a completed response, use its session `id` to check the local database:

```sh
docker compose exec postgres psql -U trunk -d trunk -c \
  "SELECT status, frame_count, jsonb_array_length(evidence) AS corners, blob_key FROM race_sessions WHERE id = '<session-id>';"
```

The local integration suite uses a separate database named `trunk_test`. Set `TEST_DATABASE_URL` to a dedicated database whose name ends in `_test`; the suite applies migrations there and cleans up only rows it created. It skips if the variable is unset.

## Test and Build

From the repository root:

```sh
npm run typecheck
npm test
```

From `worker/`:

```sh
go test ./...
go vet ./...
go build ./...
```

The cross-language contract test validates the committed JSON sample against the shared Zod schema. To regenerate that sample from the Go golden fixture, run from `worker/`:

```sh
UPDATE_EXTRACTION_FIXTURE=1 go test -count=1 ./internal/result -run '^TestBuildPayloadFromGoldenFixture$'
```

Then run `npm test` from the repository root to verify the generated JSON against the contract. Do not commit the binary `.race` fixture.

## Failure and Recovery

- Missing S3 key: resolve returns `404 BLOB_NOT_FOUND`; confirm bucket, region, exact key, and caller prefix.
- Worker extraction failure: the job remains pending for retries; after three deliveries the worker publishes a failed result and acknowledges the job.
- Result persistence failure: the API leaves the result pending so its consumer can retry.
- Worker interruption: pending jobs are recovered with Redis `XAUTOCLAIM` after the configured idle threshold (30 seconds).
- A failed session can be resolved again to enqueue a new extraction attempt. The original S3 object is not deleted automatically.

The current manual E2E run has verified successful extraction and Postgres persistence, content deduplication, missing-key handling, corrupt-file failure, and recovery of a simulated pending job. Killing the worker during active extraction remains to be verified.
