import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { CallMeta, ToolGateway } from '../../application/copilot-service';
import { ToolSpec } from '../../domain/agent';
import { META } from './server';

/**
 * The copilot is an MCP client like any other: it discovers tools with tools/list and calls them with tools/call over
 * a linked in-memory transport pair. Swapping in a Streamable HTTP transport would point it at a remote server.
 */
export class McpClientGateway implements ToolGateway {
  private specs: ToolSpec[] | null = null;

  private constructor(private readonly client: Client) {}

  static async connect(server: McpServer): Promise<McpClientGateway> {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new Client({ name: 'cfo-copilot-agent', version: '1.0.0' });
    await client.connect(clientTransport);
    return new McpClientGateway(client);
  }

  async listTools(): Promise<ToolSpec[]> {
    if (this.specs === null) {
      const { tools } = await this.client.listTools();
      this.specs = tools.map((t) => ({
        name: t.name,
        description: t.description ?? '',
        inputSchema: t.inputSchema as Record<string, unknown>,
      }));
    }
    return this.specs;
  }

  async callTool(name: string, args: Record<string, unknown>, conversationId: string) {
    let result;
    try {
      result = await this.client.callTool({
        name,
        arguments: args,
        _meta: { [META.conversationId]: conversationId },
      });
    } catch (error) {
      // protocol-level failure (unknown tool, arguments rejected by the schema)
      return {
        ok: false as const,
        error: error instanceof Error ? error.message : String(error),
        meta: null,
      };
    }
    const text =
      (result.content as { type: string; text?: string }[]).find((c) => c.type === 'text')?.text ??
      '';
    const m = result._meta ?? {};
    const meta: CallMeta | null =
      typeof m[META.latencyMs] === 'number'
        ? {
            source: String(m[META.source]),
            cacheHit: m[META.cacheHit] === true,
            latencyMs: m[META.latencyMs] as number,
          }
        : null;
    if (result.isError) return { ok: false as const, error: text, meta };
    return { ok: true as const, result: JSON.parse(text) as unknown, meta: meta as CallMeta };
  }

  async close(): Promise<void> {
    await this.client.close();
  }
}
