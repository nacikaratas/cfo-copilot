# ADR 0004: Live connectors with contract validation, and a replay mode recorded from the running ecosystem

- Status: accepted
- Date: 2026-12-14

## Context

The copilot is only interesting next to the five services, but CI, a reviewer's laptop and a free hosting tier cannot
run seventeen containers. Hand-written mocks drift from the real APIs and prove nothing.

## Decision

- Each service has one adapter (`src/infrastructure/connectors/ledgerline.ts`) over a tiny `HttpJson` port. The adapter
  owns a **zod schema of the slice of the service's API it uses**, taken from that service's controllers. A breaking
  change upstream fails as `UpstreamError("stock: unexpected response from /alerts/low-stock: ...")`, never as a wrong
  number.
- `FetchHttp` (live) has a hard timeout per call (`CONNECTOR_TIMEOUT_MS`, default 3 s) and joins base URL and path
  without dropping a base path prefix (a bug the live-mode test caught: `new URL('/x', 'http://gw/stock/')` drops
  `/stock`).
- `scripts/snapshot.ts` runs every tool once against the **running ecosystem** through `RecordingHttp` and writes the
  raw responses to `fixtures/ledgerline-snapshot.json`. `ReplayHttp` serves them. Replay mode therefore exercises the
  same adapters and contract schemas on real payloads, and is the default for `docker compose up`.
- `docker-compose.ecosystem.yml` builds all five services from their sibling repositories plus the copilot in live
  mode; `scripts/seed-ecosystem.sh` and `scripts/seed-scenario.ts` load demo data through the services' own public
  APIs (no database access across service boundaries).

## Consequences

- Replay answers are as of `capturedAt` (shown in the console). Re-record after changing a service.
- Tools that would take free-form arguments per upstream request would not replay; the fraud connector therefore
  always requests the service's maximum page and slices locally (one request shape for every `window`).
