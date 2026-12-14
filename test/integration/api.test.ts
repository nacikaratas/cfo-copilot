import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AddressInfo } from 'node:net';
import { sql } from 'kysely';
import request from 'supertest';
import { TOOL_NAMES } from '../../src/domain/agent';
import { Pg, startApp, startPg } from '../support/env';

let pg: Pg;
let env: Awaited<ReturnType<typeof startApp>>;
const http = () => request(env.app.getHttpServer());

beforeAll(async () => {
  pg = await startPg();
  env = await startApp(pg); // replay connectors from fixtures/, offline planner
});
afterAll(async () => {
  await env.close();
  await pg.stop();
});

describe('HTTP API (replay mode, real PostgreSQL)', () => {
  it('POST /v1/chat answers, stores the conversation and audits each tool call', async () => {
    const res = await http()
      .post('/v1/chat')
      .send({ message: 'Bu ay nakit durumumuz ne, riskli işlem var mı, hangi stoklar kritik?' })
      .expect(200);
    expect(res.body).toMatchObject({
      provider: 'fake (offline planner)',
      fallback: false,
      grounding: { grounded: true },
    });
    expect(res.body.steps.map((s: { tool: string }) => s.tool)).toEqual([
      'get_cash_position',
      'get_critical_stock',
      'get_fraud_risk',
    ]);
    expect(res.body.answer).toContain('Toplam kasa ve banka');

    const follow = await http()
      .post('/v1/chat')
      .send({
        message: 'Peki satın alma tarafında bekleyen ne var?',
        conversationId: res.body.conversationId,
      })
      .expect(200);
    expect(follow.body.conversationId).toBe(res.body.conversationId);
    expect(follow.body.answer).toContain('NRD-2026-1207');

    const conv = await http().get(`/v1/conversations/${res.body.conversationId}`).expect(200);
    expect(conv.body.messages.map((m: { role: string }) => m.role)).toEqual([
      'user',
      'assistant',
      'user',
      'assistant',
    ]);
    expect(conv.body.messages[1].trace.steps[0]).toMatchObject({
      tool: 'get_cash_position',
      ok: true,
      meta: { source: 'replay' },
    });
    const list = await http().get('/v1/conversations').expect(200);
    expect(list.body[0]).toMatchObject({ id: res.body.conversationId, messages: 4 });

    const slo = await http().get('/v1/audit/slo?hours=1').expect(200);
    expect(slo.body.map((r: { tool: string }) => r.tool)).toEqual([
      'get_cash_position',
      'get_critical_stock',
      'get_fraud_risk',
      'get_procurement_pipeline',
    ]);
  });

  it('the second identical question is served from the cache', async () => {
    const a = await http()
      .post('/v1/chat')
      .send({ message: 'What is our profit and margin?' })
      .expect(200);
    const b = await http()
      .post('/v1/chat')
      .send({ message: 'What is our profit and margin?' })
      .expect(200);
    expect(a.body.steps[0].meta.cacheHit).toBe(false);
    expect(b.body.steps[0].meta.cacheHit).toBe(true);
    expect(b.body.answer).toBe(a.body.answer);
  });

  it('validation and not-found errors have one shape', async () => {
    expect((await http().post('/v1/chat').send({}).expect(400)).body).toMatchObject({
      statusCode: 400,
      error: 'ValidationError',
    });
    await http().post('/v1/chat').send({ message: 'x', conversationId: 'nope' }).expect(400);
    await http()
      .post('/v1/chat')
      .send({ message: 'x', conversationId: '00000000-0000-4000-8000-000000000000' })
      .expect(404);
    await http().get('/v1/conversations/00000000-0000-4000-8000-000000000000').expect(404);
    await http().post('/v1/tools/drop_tables').send({}).expect(404);
    await http().post('/v1/tools/get_critical_stock').send({ limit: 0 }).expect(400);
    await http().get('/v1/audit/slo?hours=0').expect(400);
  });

  it('tools, direct calls, connectors, health and Swagger', async () => {
    const tools = await http().get('/v1/tools').expect(200);
    expect(tools.body.map((t: { name: string }) => t.name)).toEqual([...TOOL_NAMES]);
    const direct = await http().post('/v1/tools/get_reconciliation_status').send({}).expect(200);
    expect(direct.body).toMatchObject({
      source: 'replay',
      result: { totals: { bankUnmatched: 16, ledgerUnmatched: 14 } },
    });
    const connectors = await http().get('/v1/connectors').expect(200);
    expect(connectors.body).toMatchObject({ mode: 'replay', llm: 'fake (offline planner)' });
    expect(connectors.body.snapshotCapturedAt).toMatch(/^\d{4}-/);
    expect(connectors.body.services).toHaveLength(5);
    await http().get('/health').expect(200, { status: 'ok' });
    await http().get('/docs').expect(200);
  });
});

describe('MCP Streamable HTTP endpoint', () => {
  it('serves initialize, tools/list and tools/call to a standard MCP client; calls are audited as mcp-http', async () => {
    const server = await env.app.listen(0);
    const port = (server.address() as AddressInfo).port;
    const client = new Client({ name: 'external-agent', version: '1.0.0' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`)),
    );
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(6);
    const r = await client.callTool({ name: 'get_critical_stock', arguments: { limit: 1 } });
    const body = JSON.parse((r.content as { text: string }[])[0]!.text);
    expect(body).toMatchObject({ outOfStock: 1, items: [{ sku: 'TUBE-ST', onHand: 0 }] });
    const { prompts } = await client.listPrompts();
    expect(prompts.map((p) => p.name)).toEqual(['cfo_brief']);
    await client.close();

    const { rows } =
      await sql`SELECT caller, tool FROM tool_calls WHERE caller = 'mcp-http'`.execute(pg.db);
    expect(rows).toEqual([{ caller: 'mcp-http', tool: 'get_critical_stock' }]);
    await request(server).get('/mcp').expect(405);
  });
});
