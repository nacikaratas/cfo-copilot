import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { Caller, Connectors } from '../../application/ports';
import { TOOL_CATALOG } from '../../application/tool-catalog';
import { ToolExecutor } from '../../application/tool-executor';
import { SERVICES } from '../../domain/snapshots';

export const META = {
  conversationId: 'ledgerline/conversationId',
  source: 'ledgerline/source',
  cacheHit: 'ledgerline/cacheHit',
  latencyMs: 'ledgerline/latencyMs',
} as const;

const SERVICE_REPOS: Record<string, string> = {
  ledger: 'ledger-core',
  stock: 'stockwise',
  reconcile: 'reconcile-ai',
  fraud: 'fraudshield',
  procure: 'procurepilot',
};

/**
 * The Model Context Protocol face of the Ledgerline ecosystem: six read-only tools, one resource (connector status)
 * and one prompt (the CFO brief). One factory serves every transport; `caller` says which one, for the audit trail.
 */
export function createMcpServer(
  executor: ToolExecutor,
  connectors: Connectors,
  caller: Caller,
): McpServer {
  const server = new McpServer(
    { name: 'cfo-copilot', version: '1.0.0' },
    {
      instructions:
        'Read-only finance and operations data of Ledgerline: ledger, inventory, bank reconciliation, fraud and procurement. Every figure in an answer should come from a tool result.',
    },
  );

  for (const tool of TOOL_CATALOG) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.input,
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
      },
      async (args: Record<string, unknown>, extra) => {
        const raw = extra._meta?.[META.conversationId];
        const conversationId = typeof raw === 'string' ? raw : null;
        const started = performance.now();
        try {
          const run = await executor.execute(tool.name, args, { caller, conversationId });
          return {
            content: [{ type: 'text' as const, text: JSON.stringify(run.result) }],
            _meta: {
              [META.source]: run.source,
              [META.cacheHit]: run.cacheHit,
              [META.latencyMs]: run.latencyMs,
            },
          };
        } catch (error) {
          // A failing service is reported to the model as a tool error, so it can answer the rest of the question.
          return {
            isError: true,
            content: [
              {
                type: 'text' as const,
                text: error instanceof Error ? error.message : String(error),
              },
            ],
            _meta: {
              [META.source]: connectors.mode,
              [META.cacheHit]: false,
              [META.latencyMs]: Math.round(performance.now() - started),
            },
          };
        }
      },
    );
  }

  server.registerResource(
    'connectors',
    'ledgerline://connectors',
    {
      title: 'Ledgerline connectors',
      description: 'Mode (live / replay) and health of the five services',
      mimeType: 'application/json',
    },
    async (uri) => {
      const health = await Promise.all(
        SERVICES.map(async (s) => ({
          service: s,
          repo: SERVICE_REPOS[s],
          ...(await connectors.health(s)),
        })),
      );
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: JSON.stringify({ mode: connectors.mode, services: health }),
          },
        ],
      };
    },
  );

  server.registerPrompt(
    'cfo_brief',
    {
      title: 'CFO morning brief',
      description: 'Cash, risk, inventory, reconciliation and procurement in one answer',
      argsSchema: { language: z.enum(['en', 'tr']).optional() },
    },
    ({ language }) => ({
      messages: [
        {
          role: 'user' as const,
          content: {
            type: 'text' as const,
            text:
              language === 'tr'
                ? 'Genel durum özeti: nakit durumumuz ne, riskli işlem var mı, hangi stoklar kritik, mutabakatta ve satın almada bekleyen ne var?'
                : 'Morning brief: what is our cash position, are there risky transactions, which stock is critical, what is pending in reconciliation and procurement?',
          },
        },
      ],
    }),
  );

  return server;
}
