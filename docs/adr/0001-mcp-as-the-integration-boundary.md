# ADR 0001: The Model Context Protocol is the integration boundary, and the copilot is just one MCP client

- Status: accepted
- Date: 2026-12-14

## Context

The copilot needs data from five services built on earlier days (ledger-core, stockwise, reconcile-ai, fraudshield,
procurepilot). The usual shortcut is to hard-wire "function calling" inside the chat backend: the tools exist only for
that one model loop. Then the same data cannot be offered to Claude Desktop, an IDE or another team's agent without a
second integration.

## Decision

1. **One MCP server** (`src/infrastructure/mcp/server.ts`) exposes six tools, one resource (`ledgerline://connectors`)
   and one prompt (`cfo_brief`). The tool catalogue (`src/application/tool-catalog.ts`) is the single definition of
   name, description, zod input schema and cache lifetime.
2. **Three transports, one executor.** The same server factory is served
   - in process, over a linked `InMemoryTransport` pair, to the copilot's own agent loop;
   - over **Streamable HTTP** (`POST /mcp`, stateless: a fresh server + transport per request) to any MCP client;
   - over **stdio** (`dist/stdio.js`) for desktop clients.
   Every call goes through `ToolExecutor`, so validation, caching and the audit trail are identical for all callers.
   The `caller` column of `tool_calls` says which transport made the call.
3. **The copilot is an MCP client.** `CopilotService` only knows a `ToolGateway` (`listTools`, `callTool`); the
   implementation is an MCP `Client`. The model sees the tool list exactly as an external client does.
4. **Coarse, business-level, read-only tools.** `get_cash_position`, not `http_get(url)` or `run_sql(query)`. Each tool
   is annotated `readOnlyHint: true, destructiveHint: false`, and none of the connectors calls a write endpoint. Day 08
   (askledger) shows the other end of the spectrum: free-form SQL behind five guard layers. For a CFO assistant, fixed
   tools are the safer default: the blast radius of a prompt injection is "reads one more report".

## Consequences

- Adding a client costs nothing: the README shows Claude Desktop configuration and `scripts/mcp-probe.ts` is a
  standalone SDK client.
- The in-memory hop costs JSON serialisation per call (well under a millisecond here) and gives one code path.
- Tool results travel as JSON text content; call metadata (source, cache hit, latency) travels in `_meta`, so it is
  visible to clients without polluting what the model reads.
- Stateless Streamable HTTP means no server-initiated notifications (no `tools/list_changed`); the tool list is static,
  so nothing is lost today.
