# ADR 0003: A shared PostgreSQL cache with advisory-lock single flight, and an append-only audit trail

- Status: accepted
- Date: 2026-12-14

## Context

Five services answer the copilot, and a burst of the same question (a CFO dashboard refreshed by a team at 09:00)
must not become a burst on the ledger or the fraud service. The copilot may run as several replicas. Every tool call
must also be traceable: who asked what, which source answered, how long it took, what failed.

## Decision

**Cache (`tool_cache`, `PgToolCache`)**

- Key: `(namespace, tool, md5(args::jsonb::text))`. `jsonb` stores object keys in a canonical order, so
  `{"limit":5,"window":200}` and `{"window":200,"limit":5}` share an entry; the hash is a stored generated column.
- Hit: one `UPDATE ... SET hits = hits + 1 ... RETURNING result` (read and count in one round trip).
- Miss: a transaction takes `pg_advisory_xact_lock(hashtextextended(key))`, re-checks, and only then calls the
  service. Concurrent identical misses wait on the lock and find the fresh row. Measured: 50 concurrent identical
  calls against a 200 ms service -> **1 upstream call** (`docs/explain.txt`); the integration test asserts 25 -> 1, and
  the live-mode test asserts 15 identical HTTP questions -> 1 request to the service.
- Per-tool TTL in the catalogue: 60 s for ledger/stock/procurement, 120 s reconciliation, 15 s fraud.
- Failures are never cached (the transaction rolls back), so a recovered service is used at once.
- `UNLOGGED`: the cache is derived data. No WAL writes; after a crash PostgreSQL truncates it, which a cache allows.

**Audit (`tool_calls`)**

- One row per call from every transport, written by `ToolExecutor` whatever the outcome.
- Append-only by trigger (`UPDATE`, `DELETE`, `TRUNCATE` raise `insufficient_privilege`).
- CHECKs encode the rules: an error row must have an error message and an ok row must not; a cache hit cannot be a
  failure; `caller` and `source` are closed sets; latency is non-negative.

## Trade-offs

- **A connection is held while the upstream call runs** (bounded by the 3 s connector timeout). With a pool of 20 and
  many *different* slow keys, the pool can drain. Acceptable for six coarse tools; the alternative is a lease row
  (`INSERT ... status='loading'`) committed before the call, which costs a second transaction and stale-lease handling.
- The advisory lock key is a 64-bit hash; a collision only serialises two unrelated keys, never mixes their results
  (the row key is exact).
- Redis would be the conventional cache. PostgreSQL is already here, the volumes are tiny, and the lock gives single
  flight across replicas without another moving part.
