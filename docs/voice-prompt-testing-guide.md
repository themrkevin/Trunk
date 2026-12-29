# Voice Prompt Live Testing Guide

> Last updated: 2026-12-18
>
> This is the operator-facing guide for live voice-proxy testing. It is separate
> from implementation planning and is not part of CI.

## Purpose

This guide verifies real provider and network behavior that the fake upstream
tests cannot prove. It is opt-in and may require credentials or incur provider usage.

A successful smoke test demonstrates transport behavior only. It does not by itself verify:
- Live `get_race_anomalies` invocation or account-scoped race-session retrieval.
- Tuning correctness or setup recommendations.
- Recording selection or car identity.
- Native app playback or microphone barge-in quality.

## Prerequisites

**Run every command in this guide from the Trunk repository root.**

- Load `GEMINI_API_KEY`, `GEMINI_LIVE_MODEL`, and local auth values through
  `scripts/secrets.zsh` or the approved environment mechanism.
- For the normal supported development stack, start Docker Desktop and compose
  infrastructure (Postgres and Redis). If PostgreSQL is unreachable, the API
  falls back to in-memory persistence; an unreachable configured Redis can prevent
  startup while its client retries.
- Use `npm run dev:local-auth` for the test server.
- Use the repository's configured Gemini Live model unless intentionally testing
  a replacement model.
- Use synthetic text such as “Describe tire balance in GT7 at a high level.”
- Do not send race data, setup details, raw audio, credentials, personal text,
  or other user-sensitive material.
- Do not enable SDK verbose logging or print WebSocket URLs. Gemini may place
  the API key in a WebSocket URL internally.

## 1. Start Infrastructure (Recommended)

From the repository root:

```zsh
docker compose up -d
docker compose ps
```

Wait until `postgres` and `redis` report healthy. The MVP WebSocket does not use
Postgres or Redis, but starting them exercises the normal development stack and
prevents a voice test from silently running in DB-free fallback mode.

## 2. Start the API

From the repository root, run the existing root `dev` script:

```zsh
npm run dev
```

For auth-enabled live testing, use the dedicated test-only auth script:

```zsh
npm run dev:local-auth
```

For a safe restart that stops duplicate Trunk API watchers and listeners first:

```zsh
npm run dev:clean
npm run dev:local-auth:clean
```

API development configuration is centralized in `scripts/run-api.zsh`. Override it outside the npm command:

```zsh
TRUNK_API_PORT=3005 npm run dev:local-auth:clean
LOCAL_AUTH_TOKEN=custom-test-token npm run dev:local-auth
PORT=3005 npm run dev
```

The runner also treats `TRUNK_API_PORT` as the canonical API port, falling back to `PORT`, then `3004`. Set `RACE_ENGINEER_PROXY_URL` in the app when changing the port.

To inspect without stopping anything:

```zsh
zsh scripts/ensure-api-stopped.zsh "${TRUNK_API_PORT:-3004}" --check
```

Use `Authorization: Bearer test-token` when this authenticated variant is running.
The token is test configuration only; do not use it as a real credential or
commit it in environment files.

`npm run dev` resolves to `npm run dev --workspace api`; `npm run dev:local-auth`
adds test-only auth variables. The API workspace script builds contracts and
loads the approved Keychain secrets through `scripts/secrets.zsh`; do not add a
second secrets source to the command.

Stop and investigate instead of continuing if startup prints a provider key,
request URL, authorization header, or raw audio payload.

### Physical iPhone Debug Build

1. Connect the Mac and iPhone to the same trusted Wi-Fi network. Find the Mac's
  Wi-Fi address and local hostname:

  ```zsh
  ipconfig getifaddr en0
  scutil --get LocalHostName
  ```

  If `en0` is not the active Wi-Fi interface, find the address in macOS Network
  settings instead.
2. Stop the API if it is already running. Start it bound to the Mac's Wi-Fi
  address, replacing the example with the address from step 1:

  ```zsh
  HOST=192.168.1.20 npm run dev:local-auth
  ```

3. In Xcode, choose **Product > Scheme > Edit Scheme > Run > Arguments**.
  Under **Environment Variables**, add `RACE_ENGINEER_PROXY_URL` with the value
  `http://<Mac-local-hostname>.local:3004`, replacing the placeholder with the
  hostname from step 1. Run the Debug build on the iPhone from Xcode so the
  launch environment is supplied.
4. Allow local-network and microphone access when prompted. Ensure the Mac's
  firewall and Wi-Fi client isolation do not block access to TCP port 3004.

Simulator Debug builds default to `http://127.0.0.1:3004`; the same environment
variable can override that default. Device Debug builds require an explicit URL.
An invalid or missing device URL leaves the proxy unconfigured, with no automatic
direct-Gemini fallback. Release builds do not use this development configuration.

Debug builds permit local-network ATS access for testing. A `.local` hostname is
recommended because iOS 17 applies additional ATS rules to IP addresses. This
connection and its test token are unencrypted: use only a trusted network. Real
deployments require TLS (`wss://`) and proper authentication. Device microphone,
hostname resolution, and network access still require a physical-device smoke test.

## 3. Connect and Establish a Session

Use a WebSocket client that can send JSON text frames and binary frames.

1. Connect to:
   `ws://127.0.0.1:3004/v1/voice-assistant/sessions`
2. Add:
   `Authorization: Bearer test-token`
3. Wait for the WebSocket upgrade before sending protocol messages.
4. Send:

```json
{
  "protocolVersion": "voice-assistant/mvp",
  "type": "session_start",
  "payload": { "visitId": "smoke-001" }
}
```

Expected state:

- The API authenticates and creates one upstream Gemini session.
- The API does **not** send `ready` for WebSocket `onopen` alone.
- The API sends `ready` only after Gemini setup acknowledgment.
- No Gemini credential or provider key appears in client messages.

Stop if `ready` never arrives within the configured setup deadline or repeated
connections leak upstream sessions.

## 4. Verify Text Conversation

After `ready`, send:

```json
{
  "protocolVersion": "voice-assistant/mvp",
  "type": "text_input",
  "payload": { "text": "Describe tire balance in GT7 at a high level." }
}
```

Observe:

- `input_transcript`, if transcript delivery is enabled.
- `output_transcript`, if the provider emits it.
- Multiple binary `audio_output` frames when Gemini sends PCM.
- `turn_completed` after the response turn.
- Text frames are not interpreted as binary audio.
- Binary frames are not parsed as JSON.

Text/PCM ordering may differ. Record sequence and timing rather than requiring
provider fields in a fixed frame order.

## 5. Verify Binary Audio Input

Use synthetic 16 kHz mono 16-bit little-endian PCM data. It may be silence or a
generated test tone; do not use a personal or unknown recording.

1. Send 20 ms PCM frames (640 bytes at 16 kHz) as binary frames.
2. Send:

```json
{
  "protocolVersion": "voice-assistant/mvp",
  "type": "audio_end",
  "payload": null
}
```

Observe:

- The API accepts the binary frame format and size.
- `ready` precedes input acceptance.
- Gemini emits transcripts/audio or a controlled provider error.
- Oversized, malformed, or empty frames receive `error` rather than upstream relay.

Shorten or remove synthetic PCM if it triggers unexpected content or provider
usage limits.

## 6. Verify Interruption and Cleanup

Ask Gemini for a long response. While response audio is being received:

1. Send synthetic text or a future explicit interruption message supported by
   the native client.
2. Observe downstream `interruption` if Gemini emits `serverContent.interrupted`.
3. Send `cancel_turn` and verify obsolete output stops or is clearly marked stale.
4. Close the WebSocket normally.
5. Confirm the upstream Gemini session closes and no pending tasks remain.

Text-based interruption does not prove acoustic barge-in. Real microphone
barge-in belongs in native app integration testing.

## 7. Verify Authentication and Failure Handling

Repeat with:

- Missing or wrong `Authorization`: connection closes `1008`.
- A second `session_start`: typed `ALREADY_STARTED` error.
- Invalid JSON: typed `INVALID_CONTROL` or `INVALID_FRAME` error.
- Binary data before `ready`: typed `NOT_READY` error.
- One frame above 64 KiB: typed `INVALID_FRAME` error.
- Disconnect immediately after setup: upstream closes without a leak.
- Stop or fail the upstream: typed provider error and clean downstream close.

## 8. Record Results

Record only sanitized evidence:

- Date and model used.
- Setup latency and time to first audio.
- Text/audio response success.
- Interruption observed or not observed.
- Provider close category, not raw headers or URLs.
- Queue/backpressure observations.
- Provider usage/error category.

Do not record API keys, key-bearing WebSocket URLs, raw PCM, raw transcripts,
provider tokens, race data, or user-sensitive text.

## Pass Criteria

The MVP is ready to proceed when:

- Setup reaches `ready` and setup failures are typed.
- Text and synthetic PCM reach Gemini.
- Binary audio/output and transcript/control fields relay correctly.
- Normal and interrupted responses do not leak upstream sessions or tasks.
- Authentication and malformed frames are rejected safely.
- Disconnect cleanup works for downstream and upstream failures.
- The process remains within observed setup, idle, frame, and queue limits.

Hermetic race-anomaly and voice-session lifecycle tests pass. Current
`domain-caution` tags and `data-warning` entries are worker-produced candidate
signals only; they are not confirmed anomalies until corroborated across laps,
corners, and independent telemetry variables.

An opt-in direct
provider probe validates Live tool declaration and matching-ID response delivery:

```zsh
npm run probe:race-anomalies
```

The direct probe uses synthetic anomaly data and now observes provider tool
cancellation IDs for a pending call. It does not verify account-scoped race-session
retrieval or native-device acoustic barge-in.

For account isolation, use the authenticated race-session API:

- Create or complete a synthetic race session as `test-user`.
- Request it with `Authorization: Bearer test-token` and expect `200`.
- Repeat with a different authenticated subject and expect `404`/`SESSION_NOT_FOUND`.
- Verify the anomaly tool receives only the subject's own resolved session.

For provider cancellation, run `npm run probe:race-anomalies` and record whether
`cancellationIdsReceived` and `cancellationMatchedPendingTool` are both observed.
Absence of cancellation IDs is inconclusive, not a pass or a failure.

A 2026-12-21 run passed normal provider tool delivery: setup acknowledged, one
anomaly tool call was received, one matching call-ID result was sent, thirteen
audio chunks were counted, and the post-tool turn completed. Synthetic activity
was sent, but the provider returned zero cancellation IDs, so cancellation support
remains inconclusive rather than failed or confirmed.

A 2026-12-18 run passed the provider portion: setup acknowledged, one anomaly
