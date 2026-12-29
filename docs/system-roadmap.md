# RaceEngineer System Roadmap

> Status snapshot: 2026-12-29. This page is the cross-system orientation and
> progress index. Subsystem plans linked below remain the source of detailed
> requirements, implementation tasks, and verification criteria.

## System Shape

```mermaid
flowchart LR
    gt7["Gran Turismo 7"] -->|"UDP telemetry"| app["RaceEngineer iOS"]
    app -->|"local parse, dashboard, .race recording"| local["On-device session library"]
    local -.->|"future upload and resolve"| s3[("S3 blob store")]
    s3 -->|"resolve blob key and hash"| evidence["Trunk evidence API"]
    evidence -->|"queue extraction"| redis[("Redis Streams")]
    redis --> worker["Go evidence worker"]
    worker -->|"extraction result"| evidence
    evidence --> db[("Postgres")]
    app -->|"voice proxy"| voice["Trunk voice API"]
    voice <--> gemini["Gemini Live"]
    voice -->|"get_race_anomalies"| db
```

Live UDP parsing and dashboard updates stay on-device. The separate evidence
pipeline processes uploaded `.race` files on Trunk. Voice uses the Trunk proxy;
when a backend `raceSessionId` is attached, the API can query account-scoped
stored evidence.

## Current Status

| Area | Status | Boundary / remaining work |
|---|---|---|
| Live GT7 telemetry | Functional | iOS receives UDP, decrypts/parses the current Packet C layout, and drives the dashboard. Packet-format compatibility hardening is deferred. |
| Recording | Functional | Manual/automatic `.race` recording and local session discovery/metadata inspection work. Session-detail playback is implemented in TelemetryKit but the UI's Review Session action is still a placeholder. |
| Local analysis | Library capability | TelemetryKit inspects recordings, detects events, analyzes corners, and extracts evidence. CarPerformanceTuningKit has typed request/recommendation contracts, trace validation, and a deterministic mock client. Selecting a local recording is not yet wired into the advisor's evidence workflow. |
| Evidence extraction backend | Functional with manual ingestion | Trunk resolves account-owned S3 blobs, hashes/deduplicates them, queues the Go worker, and persists versioned results in Postgres. Uploading the object is currently manual; lazy reprocessing is implemented but its remaining coverage/E2E tasks are tracked in the evidence plan. |
| Voice proxy and anomaly tool | Functionally verified | RaceEngineer uses the Trunk WebSocket proxy to Gemini Live. A DEBUG test session completed account-scoped `get_race_anomalies`; microphone-driven interruption was also observed natively. User reports normal-sounding capture/playback. Native disconnect/reconnect behavior remains unverified. |
| Race ingestion | Deferred | No native upload-intent client, `.race` upload, blob-key registry, or app-driven resolve/poll flow yet. The app currently injects a DEBUG test `raceSessionId`; this is not dynamic recording selection. |
| Tuning context and memory | Not started | Car/build identity, setup snapshots, preferences, and durable visit memory are Phase 4 work. Raw `carCode` is available, but no mapping to a confirmed car/build or spec catalog exists; track identity is not in the current telemetry payload. |

## Next Milestone

Finish the remaining native voice lifecycle check: disconnect and reconnect the
proxy and verify audio input/output recover cleanly. Then decide when to resume
race ingestion. Once ingestion is implemented, the intended app flow is to upload
or locate the selected `.race` file, call the existing Trunk resolve endpoint,
poll if it returns `202`, and attach the resulting `raceSessionId` to voice
context. The app should not decide extraction-version policy.

Do not start Phase 4 memory persistence until the required car/setup data sources
and confirmation rules are agreed. General voice advice and current evidence
queries do not depend on that work.

## Current Decisions and Deferrals

- Keep GT7 UDP parsing local in TelemetryKit; server-side live packet forwarding is not planned.
- Keep `raceSessionId` internal to app/server context; users should not need to supply it.
- Do not batch-reprocess old race sessions. Reprocessing is lazy when a selected blob is resolved.
- Live Gemini cancellation-ID observation is deferred because the configured model uses synchronous tool calls; deterministic cancellation handling remains covered by tests.
- Race ingestion is intentionally deferred and is not required for general voice conversation or backend evidence smoke tests using the DEBUG test session.

## Detailed Plans

- [Race Session Evidence Extraction](plan/evidence-system-plan.md): Trunk API, Go worker, persistence, and lazy version-aware reprocessing.
- [Race Session Ingestion](plan/race-ingestion-plan.md): app upload, blob-key registry, resolve/poll integration, and voice context binding.
- [Voice Prompt System](plan/voice-prompt-plan.md): Gemini Live proxy, evidence tool, native integration, and tuning context.
- [Voice Observability](plan/voice-observability-plan.md): privacy-safe voice lifecycle diagnostics.
- [RaceEngineer app overview](../../RaceEngineer/docs/overview.md): app and Swift package capabilities (verify against implementation plans for current integration status).
