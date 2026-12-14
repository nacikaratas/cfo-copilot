# Database design

cfo-copilot owns a small PostgreSQL 16 database. The business data stays in the five services; the copilot stores
only what an operator of an AI assistant needs: conversations, an audit trail of every tool call, and a shared cache.
Schema: [`migrations/1765700000001_copilot-schema.sql`](../migrations/1765700000001_copilot-schema.sql) (node-pg-migrate,
plain SQL). Queries are written as SQL through Kysely (`src/infrastructure/db/`).

## ER diagram

```mermaid
erDiagram
  conversations ||--o{ messages : has
  conversations |o--o{ tool_calls : "audits (copilot calls)"
  conversations {
    uuid id PK
    text title "1..80 chars"
    timestamptz created_at
    timestamptz updated_at "touched by trigger"
  }
  messages {
    bigint id PK
    uuid conversation_id FK
    text role "user | assistant"
    text content
    boolean grounded "NOT NULL iff assistant"
    jsonb trace "tool steps, provider, fallback; assistant only"
  }
  tool_calls {
    bigint id PK
    uuid conversation_id FK "null for external MCP clients"
    text caller "copilot | mcp-http | mcp-stdio | api"
    text tool
    jsonb args
    text args_hash "GENERATED md5(args::text)"
    text status "ok | error"
    text source "live | replay"
    boolean cache_hit
    int latency_ms
    text error "NOT NULL iff status = error"
  }
  tool_cache {
    text namespace PK "live | replay"
    text tool PK
    text args_hash PK "GENERATED md5(args::text)"
    jsonb args
    jsonb result
    timestamptz fetched_at
    timestamptz expires_at "CHECK > fetched_at"
    int hits
  }
```

`tool_cache` is not related by foreign key to anything: it is derived data and `UNLOGGED`.

## Rules the database enforces

| Rule | How |
|---|---|
| The audit trail cannot be edited | `BEFORE UPDATE OR DELETE` row trigger and `BEFORE TRUNCATE` statement trigger raise `42501` |
| A failure says why; a success has no error | `CHECK ((status = 'error') = (error IS NOT NULL))` |
| A cache hit is never a failure | `CHECK (NOT (cache_hit AND status = 'error'))` |
| Callers and sources are closed sets | `CHECK (caller IN (...))`, `CHECK (source IN (...))` |
| Tool names are identifiers, not free text | `CHECK (tool ~ '^[a-z_]{3,64}$')` |
| Only answers carry a grounding verdict and a trace | `CHECK ((role = 'assistant') = (grounded IS NOT NULL))`, `CHECK (role = 'assistant' OR trace IS NULL)` |
| A cache entry has a positive lifetime | `CHECK (expires_at > fetched_at)` |
| Equal arguments share a cache entry whatever their key order | `args_hash GENERATED ALWAYS AS (md5(args::text))` on `jsonb` (canonical key order), part of the primary key |

Each rule has an integration test against real PostgreSQL (`test/integration/database.test.ts`).

## Indexes and why

| Index | Serves | Why this shape |
|---|---|---|
| `tool_calls_slo_idx (created_at, tool) INCLUDE (latency_ms, status, cache_hit)` | `GET /v1/audit/slo` (per-tool calls, error rate, cache hit rate, p50, p95 over a window) | Range on `created_at` first; every other column the query reads is in the index, so it is an **index-only scan** with `Heap Fetches: 0` |
| `tool_calls_failures_idx (created_at DESC) WHERE status = 'error'` | `GET /v1/audit/failures` | Failures are ~0.5 % of rows: a **partial index** holds only them (96 kB vs a 65 MB table) |
| `tool_calls_conversation_idx (conversation_id) WHERE conversation_id IS NOT NULL` | per-conversation trace lookups | external MCP clients have no conversation; their rows stay out of the index |
| `messages_conversation_idx (conversation_id, id)` | conversation history in order | equality + order in one index |
| `tool_cache` primary key `(namespace, tool, args_hash)` | every cache read and upsert | `UPDATE ... RETURNING` hit path and `ON CONFLICT` miss path |

## EXPLAIN ANALYZE evidence

500 000 audit rows over ~29 days, `VACUUM ANALYZE`d (`scripts/explain-report.ts`, full output in
[`explain.txt`](explain.txt)).

**SLO query, last 24 h (17 282 rows)**

```
GroupAggregate  (actual time=14.390..18.385 rows=6 loops=1)
  Group Key: tool
  Buffers: shared hit=11 read=226
  ->  Sort  (actual time=13.398..14.136 rows=17282 loops=1)
        Sort Key: tool
        ->  Index Only Scan using tool_calls_slo_idx on tool_calls  (actual time=0.172..8.906 rows=17282 loops=1)
              Index Cond: (created_at > (now() - '24:00:00'::interval))
              Heap Fetches: 0
Execution Time: 18.615 ms
```

Same query with index scans disabled: `Parallel Seq Scan on tool_calls`, **8 408 buffers** instead of 237 (35x fewer
pages touched), 36.6 ms instead of 18.6 ms. The time gap is small here only because the whole table is in RAM; the
buffer gap is what grows with the table and with cold caches.

**Recent failures (partial index)**

```
Limit  (actual time=0.037..0.061 rows=20 loops=1)
  Buffers: shared hit=22
  ->  Index Scan using tool_calls_failures_idx on tool_calls  (actual time=0.036..0.059 rows=20 loops=1)
Execution Time: 0.078 ms
```

Without it: parallel seq scan + top-N heapsort, 8 408 buffers, 31.3 ms (400x slower).

### An honest cost

| Relation | Size |
|---|---|
| `tool_calls` (heap) | 65 MB |
| `tool_calls_slo_idx` | **79 MB** |
| `tool_calls_pkey` | 17 MB |
| `tool_calls_failures_idx` | 96 kB |

The covering index is **larger than the table** (it repeats `tool` text and three INCLUDE columns per row) and every
insert maintains it. It pays off because the SLO panel is polled; if it were not, a BRIN index on `created_at`
(a few kB) and a heap scan of the window would be the better trade. At higher volume the right move is an hourly
rollup table (`tool_calls_hourly`, filled by a scheduled `INSERT ... SELECT ... GROUP BY`) and monthly partitions of
`tool_calls` with old partitions detached; both are on the roadmap.

## Cache single flight

```
50 concurrent identical calls, upstream takes 200 ms: upstream calls = 1, wall time = 482 ms
```

The first caller takes `pg_advisory_xact_lock` on the key and loads; the other 49 wait on the lock, then find the fresh
row (each re-check is one `UPDATE ... RETURNING`). The wall time above 200 ms is those 49 sequential re-checks. See
[ADR 0003](adr/0003-postgres-cache-single-flight-and-audit.md) for the trade-off of holding a connection during the
upstream call.
