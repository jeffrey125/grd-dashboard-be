# V1 architecture

## Runtime topology

```mermaid
flowchart LR
    Client --> API[API process\nmain.ts]
    API --> DB[(PostgreSQL)]
    Worker[Worker process\nworker.ts] --> DB
    Worker --> UPS[UPS API]
    Worker --> Echo[EchoShip API, request or browser]
    Worker --> FFE[FFE request or browser JSON]
    Worker --> Ntfy[ntfy]
```

The API and worker are two composition roots from one modular-monolith codebase. They share entity/repository contracts and PostgreSQL, but they do not call each other in memory. V1 runs exactly one worker, so process-local Carrier rate limiters and a simple PostgreSQL queued-run handoff are acceptable.

The worker starts polling automatically after configuration and database readiness checks pass. Operational stop/restart uses the process/container lifecycle. `carriers.is_active` controls whether a Carrier receives new scheduled work.

## Composition roots

V1-018 packages these roots in one non-root Docker image. Local Compose gates the
API/optional worker on a successful one-shot migration; it is not a production
manifest. Both roots and operator CLIs share verified PostgreSQL TLS configuration
when `DB_SSL_MODE=verify-full` is selected. See the [root README](../../README.md)
for commands and the [release audit](release-readiness.md) for managed database
and hosting gates. Caddy, production Compose and App Platform configuration remain
deferred; no hosting topology is selected by this packaging.

```text
AppModule
├── LoggingModule
├── ApplicationCacheModule
├── DatabaseModule
├── HealthModule
├── AuthModule             # API-only employee sessions, policy, and accounts
├── CarriersModule
├── ShipmentsModule
├── TrackingHttpModule
└── EventsModule

WorkerModule
├── LoggingModule
├── ApplicationCacheModule
├── DatabaseModule
├── CarrierAdaptersModule
├── TrackingWorkerModule
└── NotificationsModule
```

The scheduler is registered only in the worker composition root. Starting an API replica must never start polling.

V1-012 uses `TrackingWorkerModule` and `@nestjs/schedule@12.0.2`. The process
checks database readiness, validates all enabled Carrier registrations/configuration,
recovers interrupted work, then starts an immediate scan. Later scans occur each
minute; ticks during an active round do not start another round. No worker HTTP
listener or Start/Stop endpoint is added. `TrackingSchedulerService.status()`
exposes safe state/reason codes internally, and failures produce structured logs.

V1-013 registers UPS, V1-014 registers EchoShip API and portal modes, and V1-015 registers
both FFE modes in the worker. An enabled Carrier without valid configuration
prevents worker startup, even without Shipments. Supply credentials for every
enabled Carrier or disable it through the Carrier configuration API. Tests mock Carrier I/O; production
never returns synthetic tracking results.
EchoShip and FFE read their mode from the Carrier database row at run start and record it
on the run. Browser mode additionally requires Chromium and its OS libraries;
install using `pnpm exec playwright install --with-deps chromium`. Request mode
does not launch a browser or require an installed browser binary. Request mode
reuses validated in-memory cookies. EchoShip API mode uses EchoSync credentials
on each HTTPS call. Browser sessions are isolated per run.
FFE uses per-reference one-year JSON searches in either mode, with common mapping,
no XML, no re-login, and no automatic fallback. Chromium request-stage interception
enforces the credential origin and physical deadlines across redirect hops.
Every scan revalidates enabled Carriers. A worker-level configuration/persistence
failure stops further scans with a safe failed state; resolve it and restart the
process. Provider lookup/session errors are isolated to their run/attempts.

## Module seams

- Controllers translate HTTP and never construct TypeORM queries.
- Application services own use-case orchestration and transaction intent.
- Services depend on repository contracts defined inside the owning feature.
- TypeORM repository implementations own persistence queries.
- Carrier adapters implement one small tracking interface and hide authentication, HTTP/browser behavior, mapping, retries, and provider-specific validation.
- Feature cache services hide cache keys and invalidation behind `AbstractCacheService<TValue>`.
- Application code logs through the project-owned structured logger; only logging infrastructure imports Pino.

## Scheduled flow

```text
Worker wakes every 60 seconds
  -> select active Shipments with next_check_at <= now()
  -> group due Shipments by Carrier
  -> create one tracking_run per Carrier execution
  -> open the Carrier adapter session
  -> create/finalize one tracking_attempt per Shipment
  -> insert a snapshot only when normalized known data changed
  -> update Shipment outcome counters and next_check_at
  -> finish the run and publish allowed notifications/events
```

The scheduler tick is only a due-work scan. A Shipment's effective interval is `max(carriers.poll_interval_minutes, adapter hard minimum)`.

## Manual refresh flow

```text
Authenticated API request
  -> create queued manual tracking_run for one Shipment
  -> return 202 with the run external_id
  -> worker checks queued manual work before the next scheduled batch
  -> execute with the same adapter/outcome transaction rules
  -> API exposes run status and events
```

Manual refresh bypasses `next_check_at` and the scheduled minimum interval, but it still obeys the Carrier request-per-minute limiter. It does not move an already-active Shipment's existing scheduled `next_check_at`. A successful refresh may reactivate a Shipment paused by the not-found threshold.

V1-016 adds the Staff/Admin tracking HTTP routes. Concurrent producers serialize
on a transaction-scoped advisory lock derived from the canonical Shipment UUID;
queued/running manual work is reused with its original employee requester.

The API's EventsModule uses one lazy, dedicated PostgreSQL LISTEN connection,
shared across SSE clients through a feature-owned EventsSource contract. A reviewed
migration adds transactional triggers for Shipment/run changes and attempt
completion. Signals carry only public UUIDs; the API checks the session before
each frame, including 15-second heartbeats. Reconnection requests a fresh HTTP
read. This is transient signaling, not a broker or durable replay log.

Tracking outcome transactions determine notification content from locked before/
after state. Once committed, the worker's notification interface publishes through
an isolated Axios client. It never retries or rolls persistence back. Optional
NTFY_URL controls publishing. Failure-alert suppression is per Carrier in worker
memory; confirmed found/not-found responses reset it. Stop alerts are based on
state transitions, so repeated manual absence on an already paused Shipment does
not emit another stop alert.

## Concurrency and recovery

V1 has one worker and permits only one active run per Carrier. The worker must prevent overlapping scheduler ticks. A worker restart clears in-memory cache and sessions. On startup, stale `running` runs from the interrupted process are finalized as failed/interrupted; v1 does not claim exactly-once processing.

All Carrier runs are sequential. Queued manual runs take priority between Carrier
runs, and each session closes after its run. Shutdown aborts active adapter work
and allows up to 30 seconds for cleanup before process termination. Completed
outcomes remain saved; unfinished attempts receive retryable interruption reasons.
Queued manual runs survive. Startup cancels abandoned queued scheduled runs and
selects their work again from current Shipment state. Recovery retains V1-011's
run summary rules: a run with saved successes and failed unfinished attempts is
partially succeeded; interruption is recorded separately in its reason code.
An uncooperative adapter's late result is discarded and a late-opened session is
closed. Provider implementations must still bound their own I/O and cleanup.

Three or more workers are a later architecture milestone. That milestone requires atomic claims, leases/heartbeats, idempotency, shared or partitioned Carrier quotas, and durable recovery. Do not partially implement those mechanisms in v1.

## Cache

Both composition roots import the same global cache module, but each process receives an independent in-memory store. PostgreSQL remains authoritative. Cache misses and cache loss must change performance only, never correctness. See [`cache-design.md`](cache-design.md).

## Structured logging

The API and worker use the same Pino-backed logging module. Production writes newline-delimited JSON to stdout/stderr for the runtime to collect; the application does not write or rotate log files. Local pretty printing is an optional development command only.

Every record has a stable event name, message, level, service, component, and safe structured fields. HTTP logs carry a request correlation ID. Worker logs use child loggers carrying the run external ID, Carrier code, and safe execution context. Tracking references, credentials, authorization headers, cookies, raw Carrier responses, browser artifacts, and `source_data` are never logged.

Unknown errors pass through a safe projection before logging. It may retain an allowlisted error name/code, HTTP status, and application-local source location, but it must not serialize the original `Error`, stack, cause, request configuration, provider response, or headers. The implementation follows Ticket V1-017 and the approved reference module.

## Authentication boundary

Audit actor IDs reference Employee Accounts and remain nullable for historical/system writes. Clients never submit actor IDs; authenticated application services populate them. Worker/system writes use null until a system-actor model is explicitly approved. See [`auth-plan.md`](auth-plan.md).
