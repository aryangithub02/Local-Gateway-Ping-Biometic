# Phase 5 — Secure Gateway-to-Ping Integration

> **Contract Status:** The production Ping API contract has **not** yet been supplied or verified. This phase implements a configurable adapter, strict outbound serializer, independent delivery lifecycle, and a **development-only mock Ping API**. Do not assume compatibility with Ping's production backend until its real API documentation is verified.

## 1. Architecture & Separation of Concerns

Local event processing and cloud delivery are strictly decoupled:

1. **ADMS Ingestion (`POST /iclock/cdata`)** commits the raw event atomically to SQLite (`RECEIVED → PENDING_PROCESSING`) before returning HTTP `200`. A Ping outage never blocks or drops device uploads.
2. **Local Processing Worker (`EventProcessingWorker`)** parses and validates the raw payload into normalized attendance records (`PENDING_PROCESSING → PROCESSING → PROCESSED`).
   - Only `PROCESSED` events containing at least one normalized record become eligible for cloud delivery (`delivery_status = PENDING_DELIVERY`).
   - Empty heartbeats and failed/unsupported events keep `delivery_status = NULL` and are never transmitted.
3. **Cloud Delivery Worker (`PingDeliveryWorker`)** independently claims `PROCESSED + PENDING_DELIVERY` rows, serializes validated outbound payloads, submits them to Ping via `PingApiClient`, and updates delivery state without modifying processing status or `raw_payload`.

## 2. Independent Delivery Lifecycle

Stored in `adms_events` via additive migration `003_cloud_delivery_columns.js`:

- `PENDING_DELIVERY` — processed event awaiting outbound transmission.
- `DELIVERING` — atomically claimed by a delivery worker (`delivery_claimed_by`, `delivery_claimed_at`).
- `DELIVERED` — Ping explicitly confirmed persistence per the configured contract (`delivered_at`, `ping_response_reference`).
- `DELIVERY_FAILED` — attempt failed; records `delivery_attempts`, `delivery_last_error`, `delivery_last_error_category`, and optional `delivery_next_retry_at`.

## 3. Outbound Payload & Mock Ping API Contract

Serialized by `src/integrations/ping/deliverySerializer.js` strictly from `normalized_events_json`:

```json
{
  "schemaVersion": "1.0",
  "eventId": "gateway-event-id",
  "deviceSerial": "device-serial",
  "employeeIdentifier": null,
  "attendanceTimestamp": null,
  "verificationMethod": null,
  "attendanceStatus": null,
  "receivedAt": "ISO-8601 timestamp"
}
```

- Multi-record events keep the same envelope with a `records` array.
- Unavailable fields remain `null` (never invented).
- Raw payloads, `PushCommKey` credentials, and credential hashes are rejected by payload validation and never transmitted.
- Field names can be remapped via `fieldMap` once Ping's real contract is confirmed.

### Development Mock Contract (`src/integrations/ping/mockPingServer.js`)

- Refuses to start when `NODE_ENV=production`.
- Tags all responses with `mock: true` and `X-Mock-Ping: true`.
- Request headers: `Authorization: Bearer <PING_API_TOKEN>`, `Idempotency-Key: gw-evt-<eventId>`, `X-Gateway-Event-Id: <eventId>`.
- Accepted response (`202`): `{ "mock": true, "accepted": true, "duplicate": false, "status": "accepted", "reference": "..." }`.
- Duplicate response (`200`): `{ "mock": true, "accepted": true, "duplicate": true, "status": "duplicate", "reference": "..." }`.
- Fault simulation modes: `validation_error` (`400`), `auth_error` (`401`), `rate_limit` (`429` + `Retry-After`), `server_error` (`500`), `timeout`, `malformed_response`, `missing_acceptance`, `network_error`.

`PingApiClient` validates response acceptance explicitly rather than assuming every HTTP `2xx` confirms persistence.

## 4. Idempotency & At-Least-Once Reliability

- Uses **at-least-once** delivery semantics.
- Every attempt derives the same deterministic key `gw-evt-<event.id>` sent in `Idempotency-Key`.
- **Important limitation:** The gateway alone cannot guarantee exactly-once delivery; true duplicate suppression requires Ping's backend to enforce idempotency on `Idempotency-Key`.

## 5. Retry & Crash Recovery Strategy

- **Retryable errors:** HTTP `408`, `429`, `5xx`, timeouts, network failures, malformed `2xx` responses, and `STALE_DELIVERY_TIMEOUT`.
- **Permanent errors:** HTTP `400`, `401`, `403`, `422`, `CONTRACT_MISMATCH`, and `VALIDATION_FAILED` keep `delivery_next_retry_at = NULL` so they are preserved for inspection without wasting retry loops.
- **Backoff:** Exponential delay (`base * 2^(attempt - 1)` capped at `maxDelayMs`), honoring `Retry-After` headers when longer.
- **Stale recovery:** On startup and each cycle, `DELIVERING` rows older than `PING_WORKER_PROCESSING_TIMEOUT_MS` are recovered through `DELIVERY_FAILED` and either requeued with backoff or preserved as exhausted.
- **Ownership safety:** Workers verify `delivery_status = 'DELIVERING' AND delivery_claimed_by = workerId` before recording completion or failure.

## 6. Configuration & Production Security Requirements

See `.env.example` for all variables:

- **Enable outbound delivery:** Set `PING_API_ENABLED=true`, `PING_API_BASE_URL=...`, and `PING_WORKER_ENABLED=true`.
- **Disable outbound delivery:** Set `PING_WORKER_ENABLED=false` (default) or `PING_API_ENABLED=false`.
- **Authentication:** Store `PING_API_TOKEN` in server environment variables / secret storage only. Never commit tokens or log `Authorization` headers.
- **Production safeguards:** When `NODE_ENV=production`:
  - `PING_API_MODE` cannot be `mock`.
  - `PING_API_BASE_URL` must use `https://`.
  - `MockPingServer` refuses to start.
- **Health check (`GET /health`):** Reports `database`, `worker`, `deliveryWorker`, and non-secret `ping` status (`enabled`, `mode`, `configured`, `tokenConfigured`).
