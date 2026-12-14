/**
 * MCP over stdio, for desktop MCP clients (Claude Desktop, IDEs). Same tools, same executor. With DATABASE_URL the
 * calls are cached and audited (caller = mcp-stdio); without it they run uncached against the connectors.
 * Nothing may be written to stdout except protocol messages, so logs go to stderr.
 */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { AuditLog } from './application/ports';
import { ToolExecutor } from './application/tool-executor';
import { loadConfig } from './config';
import { createDatabase } from './infrastructure/db/database';
import { PgAuditLog } from './infrastructure/db/pg-audit';
import { noCache, PgToolCache } from './infrastructure/db/pg-tool-cache';
import { createMcpServer } from './infrastructure/mcp/server';
import { createConnectors } from './runtime';

async function main(): Promise<void> {
  const config = loadConfig({ DATABASE_URL: 'postgres://unused/unused', ...process.env });
  const { connectors } = createConnectors(config);
  const db = process.env.DATABASE_URL ? createDatabase(config.DATABASE_URL, 4) : null;
  const audit: AuditLog = db ? new PgAuditLog(db) : { record: async () => undefined };
  const cache = db ? new PgToolCache(db, connectors.mode) : noCache;
  const server = createMcpServer(
    new ToolExecutor(connectors, cache, audit),
    connectors,
    'mcp-stdio',
  );
  await server.connect(new StdioServerTransport());
  console.error(`cfo-copilot MCP server on stdio (connectors: ${connectors.mode})`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
