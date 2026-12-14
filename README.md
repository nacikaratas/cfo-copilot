# cfo-copilot

[![CI](https://github.com/nacikaratas/cfo-copilot/actions/workflows/ci.yml/badge.svg)](https://github.com/nacikaratas/cfo-copilot/actions/workflows/ci.yml)
![TypeScript strict](https://img.shields.io/badge/TypeScript-strict-3178c6)
![MCP](https://img.shields.io/badge/Model%20Context%20Protocol-server%20%2B%20client-8a2be2)
![PostgreSQL 16](https://img.shields.io/badge/PostgreSQL-16-336791)
![Tests](https://img.shields.io/badge/tests-64%20passing-3fb950)
![License: MIT](https://img.shields.io/badge/license-MIT-lightgrey)

**An MCP server and AI CFO copilot that answers "what is our cash position, is anything risky, which stock is critical?"
by calling five real finance and ERP services, showing every tool call, and refusing to show a number that no tool
returned.**

This is day 15, the finale of a 15-project portfolio built around *Ledgerline*, a fictional mid-sized company. The
copilot sits on top of five services from earlier days, each its own repository with its own database:

| Service | Day | What the copilot asks it |
|---|---|---|
| [ledger-core](https://github.com/nacikaratas/ledger-core) | 01 | trial balance -> cash position, profit and loss |
| [stockwise](https://github.com/nacikaratas/stockwise) | 05 | products at or below their reorder point |
| [reconcile-ai](https://github.com/nacikaratas/reconcile-ai) | 10 | unmatched bank lines and ledger entries, matches awaiting review |
| [fraudshield](https://github.com/nacikaratas/fraudshield) | 11 | recent fraud decisions, open analyst cases |
| [procurepilot](https://github.com/nacikaratas/procurepilot) | 13 | POs awaiting approval, invoices blocked by 3-way matching |

![demo](docs/screenshots/demo.gif)

## Screenshots

All screenshots are of the full ecosystem running locally (17 containers, `docker-compose.ecosystem.yml`), copilot in
**live** mode.

| | |
|---|---|
| ![Turkish question](docs/screenshots/01-headline-question-tr.png) **The headline question in Turkish**: three MCP tool calls (cash, stock, fraud), each with latency and source; 24 numbers traced to tool results. | ![Morning brief](docs/screenshots/02-morning-brief-en.png) **Morning brief**: all six tools, cache hits visible, a "needs attention" list across five services. |
| ![Grounding guard](docs/screenshots/04-grounding-guard.png) **Grounding guard**: a (simulated) model opens with "1,250,000.00 TRY, up 18.5%", which no tool returned. The draft is rejected and the deterministic answer is shown. | ![Partial outage](docs/screenshots/05-partial-outage.png) **fraudshield stopped**: its tool times out after 3 s, the answer covers stock and says exactly what is missing; health panel and SLO table show it. |
| ![Tool calls](docs/screenshots/03-transparent-tool-calls.png) **Transparent tool calls**: arguments, raw JSON results, cache hits. | ![MCP client](docs/screenshots/07-mcp-client.png) **Any MCP client**: the official SDK client over Streamable HTTP sees the same tools, prompt and resource. |

Swagger UI: [`docs/screenshots/06-swagger.png`](docs/screenshots/06-swagger.png)

## Architecture

```mermaid
flowchart LR
  subgraph clients [MCP clients]
    UI[Next.js console] -->|POST /v1/chat| API
    CD[Claude Desktop / IDE] -->|stdio| STDIO[dist/stdio.js]
    EXT[Other agents] -->|Streamable HTTP POST /mcp| API
  end

  subgraph copilot [cfo-copilot - NestJS]
    API[HTTP API] --> AGENT[CopilotService<br/>agent loop + budgets]
    AGENT -->|tools/list, tools/call| MCPC[MCP client]
    MCPC -->|in-memory transport| MCPS[MCP server<br/>6 read-only tools<br/>1 resource, 1 prompt]
    API --> MCPS
    STDIO --> MCPS
    AGENT --> LLM{{LLM port<br/>offline planner / OpenAI-compatible}}
    AGENT --> GROUND[Grounding check<br/>+ deterministic composer]
    MCPS --> EXEC[ToolExecutor<br/>validate, cache, audit]
    EXEC --> CONN[Connectors<br/>live HTTP / replay]
    EXEC --> PG[(PostgreSQL<br/>tool_cache UNLOGGED<br/>tool_calls append-only<br/>conversations)]
  end

  CONN --> L[ledger-core]
  CONN --> S[stockwise]
  CONN --> R[reconcile-ai]
  CONN --> F[fraudshield]
  CONN --> P[procurepilot]
```

Clean / hexagonal layering: `domain` (pure: money, tool result builders, intent routing, answer composer, grounding
check) -> `application` (tool catalogue, executor, agent loop, ports) -> `infrastructure` (connectors, PostgreSQL,
LLM adapters, MCP server/client) -> `interface` (HTTP controllers, MCP endpoint). The domain imports nothing from a
framework.

## Features

- **MCP server** with six read-only tools (`get_cash_position`, `get_profit_and_loss`, `get_critical_stock`,
  `get_reconciliation_status`, `get_fraud_risk`, `get_procurement_pipeline`), a `ledgerline://connectors` resource and
  a `cfo_brief` prompt, served over **in-memory, Streamable HTTP and stdio** transports from one factory
  ([ADR 0001](docs/adr/0001-mcp-as-the-integration-boundary.md)).
- **The copilot is an MCP client** of that server: it discovers tools with `tools/list` like Claude Desktop would.
- **Grounding check**: every number in an answer must be traceable to a tool result (both English and Turkish number
  formats, honest rounding, `K`/`bin`/`million`); otherwise the model's draft is replaced by a deterministic answer
  written from the same results ([ADR 0002](docs/adr/0002-grounding-check-and-deterministic-fallback.md)).
- **Budgets**: 4 model rounds and 8 tool calls per question; unknown tools and bad arguments come back to the model as
  tool errors, not crashes.
- **Partial failure**: a slow or failing service fails only its own tool (3 s timeout); the answer says what is missing.
- **Shared PostgreSQL cache with single flight across replicas** (`pg_advisory_xact_lock`): 50 concurrent identical
  calls -> 1 upstream request; per-tool TTL; failures never cached
  ([ADR 0003](docs/adr/0003-postgres-cache-single-flight-and-audit.md)).
- **Append-only audit trail** of every tool call from every transport, with an SLO endpoint (p50/p95, error rate,
  cache hit rate) served by an index-only scan.
- **Live and replay connectors**: live HTTP with zod contract validation of each service's payloads; replay serves
  responses recorded from the running ecosystem, so `docker compose up` works with nothing else installed
  ([ADR 0004](docs/adr/0004-live-and-replay-connectors.md)).
- **Provider-neutral LLM**: deterministic offline planner (default, no key), any OpenAI-compatible endpoint with tool
  calling (Gemini, Groq, Ollama), and a `hallucinating-demo` model to demonstrate the guard.
- **Bilingual**: questions and answers in Turkish or English.
- **One compose file for the whole ecosystem**: five services, their databases, Redis, the copilot and its console.

## Tech stack

TypeScript 5.9 (strict) · NestJS 11 · `@modelcontextprotocol/sdk` 1.x · PostgreSQL 16 · Kysely + node-pg-migrate (plain SQL) · zod ·
Next.js 15 / React 19 · Jest + Testcontainers + supertest · Playwright (screenshots) · Docker Compose · GitHub Actions

## Quick start

### 1. Copilot only (replay mode, no other repository needed)

```bash
docker compose up -d --build
# console  http://localhost:3021
# API      http://localhost:3020   Swagger http://localhost:3020/docs   MCP http://localhost:3020/mcp
```

### 2. The whole Ledgerline ecosystem (live mode)

Clone the five service repositories next to this one (`../ledger-core`, `../stockwise`, `../reconcile-ai`,
`../fraudshield`, `../procurepilot`), then:

```bash
docker compose -f docker-compose.ecosystem.yml up -d --build      # 17 containers
./scripts/seed-ecosystem.sh                                       # demo data through each service's public API
npx tsx scripts/seed-scenario.ts                                  # month-end state: stock-outs, a PO awaiting approval, a blocked invoice
npm run snapshot                                                  # optional: re-record fixtures/ for replay mode
```

Guardrail demo (simulated model that invents a figure):

```bash
docker compose -f docker-compose.ecosystem.yml --profile demo up -d copilot-api-demo
# open http://localhost:3021/?api=http://localhost:3022
```

### 3. A real model

Any OpenAI-compatible endpoint with tool calling. Gemini (free tier):

```bash
LLM_PROVIDER=openai LLM_API_KEY=... LLM_MODEL=gemini-2.0-flash docker compose up -d
# Groq:   LLM_BASE_URL=https://api.groq.com/openai/v1   LLM_MODEL=llama-3.3-70b-versatile
# Ollama: LLM_BASE_URL=http://host.docker.internal:11434/v1  LLM_API_KEY=ollama  LLM_MODEL=qwen2.5:7b
```

The grounding check applies to whatever the model writes. Note: the shipped demo uses the offline planner; no real model
was benchmarked for this project.

### 4. Use the tools from Claude Desktop (stdio)

```bash
npm ci && npm run build
```

```json
{
  "mcpServers": {
    "ledgerline": {
      "command": "node",
      "args": ["C:/path/to/cfo-copilot/dist/stdio.js"],
      "env": { "CONNECTOR_MODE": "replay" }
    }
  }
}
```

Set `CONNECTOR_MODE=live` and the `*_URL` variables to reach the running services; add `DATABASE_URL` to cache and
audit stdio calls too (`caller = mcp-stdio`).

## API examples

```bash
# Ask (Turkish or English); pass conversationId to follow up
curl -s localhost:3020/v1/chat -H 'content-type: application/json' \
  -d '{"message":"Bu ay nakit durumumuz ne, riskli işlem var mı, hangi stoklar kritik?"}'
```

```jsonc
{
  "conversationId": "5768dd51-...",
  "answer": "**Nakit durumu**\n- Toplam kasa ve banka: **232.850,50 TRY**\n...",
  "provider": "fake (offline planner)",
  "grounding": { "grounded": true, "checked": 24, "ungrounded": [] },
  "fallback": false,
  "rejectedNumbers": [],
  "steps": [
    { "tool": "get_cash_position", "args": {}, "ok": true, "result": { "totalBase": "232850.50", "...": "..." },
      "meta": { "source": "live", "cacheHit": false, "latencyMs": 46 } }
  ]
}
```

```bash
curl -s localhost:3020/v1/tools                                    # MCP tools/list as the copilot sees it
curl -s -X POST localhost:3020/v1/tools/get_critical_stock -H 'content-type: application/json' -d '{"limit":3}'
curl -s localhost:3020/v1/connectors                               # mode, model, health of the five services
curl -s 'localhost:3020/v1/audit/slo?hours=24'                     # per-tool p50/p95, error rate, cache hit rate
curl -s localhost:3020/v1/conversations

# Raw MCP (Streamable HTTP, stateless JSON-RPC)
curl -s localhost:3020/mcp -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"curl","version":"1"}}}'
npx tsx scripts/mcp-probe.ts                                       # SDK client: list + call
```

## Tests

64 tests: **47 unit** (domain + application coverage 99 %) and **17 integration** against real PostgreSQL 16
(Testcontainers).

```bash
npm run lint && npm run typecheck
npm run test:cov                         # unit, coverage gate 80 %
npx jest test/integration --runInBand    # needs Docker
```

What they prove:

- **Agent loop through a real MCP client/server pair**: the headline question makes exactly three tool calls, is
  grounded, audited with the conversation id and stored; follow-ups replay history.
- **Hallucination**: a model that writes `1,000,000.00` (or `%18,5` in Turkish) is caught; the stored trace records
  the rejected numbers; a model that only rephrases tool figures is kept.
- **Budgets**: a model that keeps calling tools is cut at 4 rounds / 8 calls; `drop_all_tables` and out-of-schema
  arguments become tool errors.
- **Partial outage**: over real sockets, a service slower than the connector timeout fails only its own tool; the
  answer names it; the failure is in the audit trail.
- **Cache single flight**: 25 concurrent identical misses -> 1 load; 15 identical HTTP questions -> 1 request to the
  service; key order does not matter; failures are not cached; TTL expiry reloads.
- **Database rules**: append-only trigger (UPDATE/DELETE/TRUNCATE refused), every CHECK, the SLO query equals a JS
  computation of p50/p95, and EXPLAIN shows the index-only scan and the partial index on 200 000 rows.
- **Contracts**: every recorded payload of the five services maps through the adapters; a changed payload, an HTTP
  error, a timeout and an unreachable host each produce a clear `UpstreamError`.
- **MCP over HTTP**: the official SDK client initializes, lists six tools and one prompt, calls a tool; the call is
  audited as `mcp-http`; `GET /mcp` is 405.

Bugs the tests caught while building: failed tools' error messages (`timed out after 3000 ms`) were not facts for the
grounding check; `new URL(path, base)` dropped a base path prefix; timeout errors were reported as "unreachable"
because a `DOMException` is not `instanceof Error` across realms; the console's scroll effect returned
`scrollIntoView`'s Promise, which React treated as a cleanup function.

## Project structure

```
src/
  domain/            money (fixed-point), snapshots, tool-results, intent, composer, grounding, agent contract
  application/       ports, tool-catalog, tool-executor, copilot-service (agent loop)
  infrastructure/
    connectors/      http (live / replay / recording), ledgerline (5 adapters + zod contracts), factory
    db/              pg-tool-cache (single flight), pg-audit (SLO), pg-conversations, migrate
    llm/             fake-llm (offline planner), openai-compat, hallucinating-demo-llm
    mcp/             server (tools, resource, prompt), in-memory-gateway (MCP client)
  interface/http/    controllers (chat, tools, ops, MCP Streamable HTTP), exception filter
  runtime.ts         composition root          main.ts / stdio.ts   entry points
migrations/          plain SQL
fixtures/            ledgerline-snapshot.json (recorded from the running ecosystem)
scripts/             seed-ecosystem.sh, seed-scenario.ts, snapshot.ts, mcp-probe.ts, explain-report.ts
test/unit, test/integration
web/                 Next.js console (+ scripts/screenshots.mjs)
docs/                adr/, database.md, explain.txt, screenshots/
```

## Engineering decisions

- [ADR 0001](docs/adr/0001-mcp-as-the-integration-boundary.md): MCP is the integration boundary; the copilot is one MCP client among many.
- [ADR 0002](docs/adr/0002-grounding-check-and-deterministic-fallback.md): every number must come from a tool result, or the answer is replaced.
- [ADR 0003](docs/adr/0003-postgres-cache-single-flight-and-audit.md): shared PostgreSQL cache with advisory-lock single flight; append-only audit.
- [ADR 0004](docs/adr/0004-live-and-replay-connectors.md): live connectors with contract validation; replay recorded from the running ecosystem.
- [Database design](docs/database.md): ER diagram, constraints, index rationale, EXPLAIN ANALYZE, and the honest cost of the covering index.

## Known limits

- Ledger figures are **to date** (the trial balance has no period filter yet), so "this month" questions get balances,
  not a monthly P&L.
- The grounding check verifies numbers, not their attribution or sign, and exempts integers 0-10 (ADR 0002).
- Replay answers are as of the snapshot time shown in the console.
- No authentication on the API or the MCP endpoint: run it on a private network (see roadmap).

## Roadmap

- Retry the model once with the rejected numbers before falling back.
- Streaming answers (SSE) with tool calls appearing as they run.
- OAuth 2.1 on the MCP endpoint (the spec's authorization flow) and per-user tool scopes.
- Period-aware ledger tools (month-to-date P&L, cash forecast from procurement commitments and receivables).
- Hourly rollup table and monthly partitions for `tool_calls`.
- An evaluation set of questions with expected tool choices, run against Gemini / Groq / Ollama.
- GitHub profile README tying the 15 projects together.

## Deploying a live demo (free tiers, step by step)

Replay mode needs only the API, its PostgreSQL and the console.

1. **Database**: create a free Neon project; copy the connection string.
2. **API** (Render free web service or Koyeb): new service from this repository, Dockerfile at the root. Environment:
   `DATABASE_URL=<neon url>?sslmode=require`, `CONNECTOR_MODE=replay`, `CORS_ORIGINS=https://<your-vercel-app>.vercel.app`,
   optionally `LLM_PROVIDER=openai` + `LLM_API_KEY`. Migrations run at start-up. Health check path: `/health`.
3. **Console** (Vercel): import the repository, root directory `web`, environment
   `NEXT_PUBLIC_API_URL=https://<your-api-host>`.
4. Open the Vercel URL. For live mode, deploy the five services the same way and set the `*_URL` variables.

## License

MIT, see [LICENSE](LICENSE).

---

## 🇹🇷 Türkçe Özet

**cfo-copilot**, Ledgerline adlı hayali şirketin önceki günlerde yazılmış beş servisini (defter, stok, banka
mutabakatı, dolandırıcılık, satın alma) **Model Context Protocol** araçları olarak sunan bir MCP sunucusu ve bu
araçları kullanan bir yapay zekâ CFO asistanıdır. "Bu ay nakit durumumuz ne, riskli işlem var mı, hangi stoklar
kritik?" sorusuna birden fazla aracı çağırarak cevap verir ve her çağrıyı (argüman, gecikme, önbellek, kaynak) şeffaf
gösterir.

- **MCP**: 6 salt-okunur araç, 1 kaynak, 1 prompt; aynı sunucu bellek içi, Streamable HTTP ve stdio üzerinden
  sunulur. Asistanın kendisi de bir MCP istemcisidir; Claude Desktop ile aynı araç listesini görür.
- **Sayı doğrulama**: cevaptaki her sayı bir araç sonucunda bulunmalı (Türkçe/İngilizce sayı biçimleri, dürüst
  yuvarlama, "bin/milyon"). Uydurma sayı içeren model taslağı reddedilir, aynı sonuçlardan deterministik cevap yazılır.
- **Kısmi arıza**: yavaş ya da kapalı bir servis yalnızca kendi aracını düşürür; cevap neyin eksik olduğunu söyler.
- **PostgreSQL**: advisory lock ile replikalar arası *single flight* önbellek (50 eşzamanlı aynı çağrı → servise 1
  istek), UNLOGGED önbellek tablosu, trigger ile değiştirilemez denetim kaydı, index-only scan ile SLO sorgusu
  (35 kat daha az buffer), kısmi index.
- **Canlı / replay**: canlı modda servislerin cevapları zod sözleşmeleriyle doğrulanır; replay modu, çalışan
  ekosistemden kaydedilmiş gerçek cevapları oynatır. Tek `docker compose` dosyası tüm ekosistemi (17 konteyner) kaldırır.
- **Testler**: 64 test (47 birim, domain+application kapsamı %99; 17 Testcontainers entegrasyon).
- Anahtar gerekmez: varsayılan model çevrimdışı deterministik planlayıcıdır; Gemini, Groq veya Ollama
  `LLM_PROVIDER=openai` ile bağlanır.
