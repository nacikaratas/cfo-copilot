import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ToolCache } from '../../src/application/ports';
import { TOOL_CATALOG } from '../../src/application/tool-catalog';
import { ToolExecutor } from '../../src/application/tool-executor';
import { TOOL_NAMES } from '../../src/domain/agent';
import { NotFoundError, UpstreamError, ValidationError } from '../../src/domain/errors';
import { noCache } from '../../src/infrastructure/db/pg-tool-cache';
import { createMcpServer } from '../../src/infrastructure/mcp/server';
import { MemoryAudit, replay } from '../support/memory';

describe('tool executor', () => {
  it('validates arguments strictly and audits every outcome', async () => {
    const audit = new MemoryAudit();
    const ticks = [0, 12, 100, 103];
    const executor = new ToolExecutor(replay(), noCache, audit, () => ticks.shift() ?? 0);
    const ok = await executor.execute(
      'get_critical_stock',
      { limit: 2 },
      { caller: 'api', conversationId: null },
    );
    expect(ok).toMatchObject({ source: 'replay', cacheHit: false, latencyMs: 12 });
    expect((ok.result as { items: unknown[] }).items).toHaveLength(2);
    await expect(
      executor.execute('get_critical_stock', { limit: 0 }, { caller: 'api', conversationId: null }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      executor.execute(
        'get_cash_position',
        { sql: 'DROP TABLE x' },
        { caller: 'api', conversationId: null },
      ),
    ).rejects.toThrow(/Unrecognized key/);
    await expect(
      executor.execute('nope', {}, { caller: 'api', conversationId: null }),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect(audit.calls).toHaveLength(1); // invalid calls never reach a service and are not audited as service calls

    const failing: ToolCache = {
      getOrLoad: async () => {
        throw new Error('boom');
      },
    };
    const ex2 = new ToolExecutor(replay(), failing, audit, () => 0);
    await expect(
      ex2.execute('get_cash_position', {}, { caller: 'copilot', conversationId: 'c1' }),
    ).rejects.toBeInstanceOf(UpstreamError);
    expect(audit.calls[1]).toMatchObject({
      tool: 'get_cash_position',
      status: 'error',
      error: 'boom',
      conversationId: 'c1',
    });
  });

  it('every catalogue tool runs on the recorded snapshot with its defaults', async () => {
    const executor = new ToolExecutor(replay(), noCache, new MemoryAudit());
    for (const name of TOOL_NAMES) {
      const r = await executor.execute(name, {}, { caller: 'api', conversationId: null });
      expect(r.result).toBeTruthy();
    }
    expect(TOOL_CATALOG.map((t) => t.name)).toEqual([...TOOL_NAMES]);
  });
});

describe('MCP server', () => {
  async function client() {
    const connectors = replay();
    const audit = new MemoryAudit();
    const server = createMcpServer(
      new ToolExecutor(connectors, noCache, audit),
      connectors,
      'mcp-http',
    );
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    const c = new Client({ name: 'test', version: '1' });
    await c.connect(a);
    return { c, audit };
  }

  it('lists six read-only tools with JSON schemas, one resource and one prompt', async () => {
    const { c } = await client();
    const { tools } = await c.listTools();
    expect(tools.map((t) => t.name)).toEqual([...TOOL_NAMES]);
    expect(
      tools.every(
        (t) => t.annotations?.readOnlyHint === true && t.annotations?.destructiveHint === false,
      ),
    ).toBe(true);
    expect(tools.find((t) => t.name === 'get_critical_stock')?.inputSchema).toMatchObject({
      type: 'object',
      properties: { limit: { type: 'integer', maximum: 50 } },
    });
    const resource = await c.readResource({ uri: 'ledgerline://connectors' });
    expect(JSON.parse((resource.contents[0] as { text: string }).text)).toMatchObject({
      mode: 'replay',
      services: expect.arrayContaining([
        expect.objectContaining({ service: 'ledger', repo: 'ledger-core', ok: true }),
      ]),
    });
    const prompt = await c.getPrompt({ name: 'cfo_brief', arguments: { language: 'tr' } });
    expect(JSON.stringify(prompt.messages)).toContain('nakit');
  });

  it('tools/call returns JSON text plus call metadata; the caller is recorded', async () => {
    const { c, audit } = await client();
    const r = await c.callTool({
      name: 'get_procurement_pipeline',
      arguments: {},
      _meta: { 'ledgerline/conversationId': 'abc' },
    });
    expect(r.isError).toBeFalsy();
    expect(JSON.parse((r.content as { text: string }[])[0]!.text)).toMatchObject({
      awaitingApproval: 1,
      exceptions: { count: 1 },
    });
    expect(r._meta).toMatchObject({ 'ledgerline/source': 'replay', 'ledgerline/cacheHit': false });
    expect(audit.calls[0]).toMatchObject({ caller: 'mcp-http', conversationId: 'abc' });
  });

  it('rejects arguments outside the schema at the protocol boundary', async () => {
    const { c } = await client();
    const r = await c.callTool({ name: 'get_fraud_risk', arguments: { limit: 999 } });
    expect(r.isError).toBe(true);
  });
});
