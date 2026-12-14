import { CopilotService, LIMITS } from '../../src/application/copilot-service';
import { Connectors } from '../../src/application/ports';
import { ToolExecutor } from '../../src/application/tool-executor';
import { NotFoundError, UpstreamError, ValidationError } from '../../src/domain/errors';
import { noCache } from '../../src/infrastructure/db/pg-tool-cache';
import { FakeLlm } from '../../src/infrastructure/llm/fake-llm';
import { HallucinatingDemoLlm } from '../../src/infrastructure/llm/hallucinating-demo-llm';
import { McpClientGateway } from '../../src/infrastructure/mcp/in-memory-gateway';
import { createMcpServer } from '../../src/infrastructure/mcp/server';
import { LlmProvider } from '../../src/domain/agent';
import { MemoryAudit, MemoryConversations, replay, ScriptedLlm } from '../support/memory';

async function setup(llm: LlmProvider, connectors: Connectors = replay()) {
  const audit = new MemoryAudit();
  const conversations = new MemoryConversations();
  const executor = new ToolExecutor(connectors, noCache, audit);
  const gateway = await McpClientGateway.connect(createMcpServer(executor, connectors, 'copilot'));
  return {
    copilot: new CopilotService(llm, gateway, conversations),
    audit,
    conversations,
    gateway,
  };
}

const call = (name: string, args: Record<string, unknown> = {}, id = name) => ({
  id,
  name,
  arguments: args,
});

describe('copilot agent loop (through a real MCP client/server pair)', () => {
  it('answers the headline question with three MCP tool calls, grounded, audited and stored', async () => {
    const { copilot, audit, conversations } = await setup(new FakeLlm());
    const a = await copilot.ask(
      'Bu ay nakit durumumuz ne, riskli işlem var mı, hangi stoklar kritik?',
    );
    expect(a.steps.map((s) => s.tool)).toEqual([
      'get_cash_position',
      'get_critical_stock',
      'get_fraud_risk',
    ]);
    expect(a.steps.every((s) => s.ok && s.meta?.source === 'replay')).toBe(true);
    expect(a.grounding).toMatchObject({ grounded: true, ungrounded: [] });
    expect(a.fallback).toBe(false);
    expect(a.answer).toContain('Nakit durumu');
    expect(audit.calls.map((c) => [c.tool, c.caller, c.conversationId])).toEqual([
      ['get_cash_position', 'copilot', a.conversationId],
      ['get_critical_stock', 'copilot', a.conversationId],
      ['get_fraud_risk', 'copilot', a.conversationId],
    ]);
    const history = await conversations.history(a.conversationId);
    expect(history.map((m) => [m.role, m.grounded])).toEqual([
      ['user', null],
      ['assistant', true],
    ]);
  });

  it('continues a conversation and replays earlier turns to the model', async () => {
    const llm = new ScriptedLlm([() => ({ content: 'ok', toolCalls: [] })]);
    const { copilot } = await setup(llm);
    const first = await copilot.ask('hello');
    await copilot.ask('and again', first.conversationId);
    const second = llm.seen[1]!;
    expect(second.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'user']);
    await expect(copilot.ask('x', '00000000-0000-0000-0000-000000000000')).rejects.toBeInstanceOf(
      NotFoundError,
    );
    await expect(copilot.ask('   ')).rejects.toBeInstanceOf(ValidationError);
    await expect(copilot.ask('x'.repeat(LIMITS.maxQuestionLength + 1))).rejects.toBeInstanceOf(
      ValidationError,
    );
  });

  it('replaces a model answer that invents a number with the deterministic grounded answer', async () => {
    const llm = new ScriptedLlm([
      () => ({ content: null, toolCalls: [call('get_cash_position')] }),
      () => ({ content: 'Cash is 1,000,000.00 TRY and rising.', toolCalls: [] }),
    ]);
    const { copilot, conversations } = await setup(llm);
    const a = await copilot.ask('What is our cash position?');
    expect(a.fallback).toBe(true);
    expect(a.rejectedNumbers).toEqual(['1,000,000.00']);
    expect(a.grounding.grounded).toBe(true);
    expect(a.answer).toContain('Total cash and bank');
    const stored = (await conversations.history(a.conversationId))[1]!;
    expect(stored.trace).toMatchObject({ fallback: true, rejectedNumbers: ['1,000,000.00'] });
  });

  it('keeps a model answer that only rephrases tool figures', async () => {
    const llm = new ScriptedLlm([
      () => ({ content: null, toolCalls: [call('get_critical_stock')] }),
      (messages) => {
        const r = JSON.parse((messages.at(-1) as { content: string }).content) as {
          outOfStock: number;
          critical: number;
        };
        return {
          content: `${r.outOfStock} product is out of stock and ${r.critical} are critical; TUBE-ST has 0 on hand vs a reorder point of 60.`,
          toolCalls: [],
        };
      },
    ]);
    const { copilot } = await setup(llm);
    const a = await copilot.ask('Which stock is critical?');
    expect(a.fallback).toBe(false);
    expect(a.grounding.grounded).toBe(true);
    expect(a.answer).toMatch(/^1 product is out of stock/);
  });

  it('a model that answers with figures but never calls a tool gets the help text instead', async () => {
    const { copilot } = await setup(
      new ScriptedLlm([() => ({ content: 'Revenue grew 18.5% to 4.2M.', toolCalls: [] })]),
    );
    const a = await copilot.ask('How is revenue?');
    expect(a.fallback).toBe(true);
    expect(a.rejectedNumbers).toEqual(['18.5%', '4.2M']);
    expect(a.answer).toContain('I can answer questions about');
  });

  it('cuts a model that keeps calling tools: tool budget and round limit', async () => {
    const many = Array.from({ length: 5 }, (_, i) => call('get_profit_and_loss', {}, `c${i}`));
    const llm = new ScriptedLlm([() => ({ content: null, toolCalls: many })]);
    const { copilot } = await setup(llm);
    const a = await copilot.ask('profit?');
    expect(llm.seen).toHaveLength(LIMITS.maxRounds);
    expect(a.steps).toHaveLength(LIMITS.maxToolCalls);
    expect(a.fallback).toBe(true); // never produced a final answer
    expect(a.answer).toContain('Profit and loss');
    const lastRound = llm.seen.at(-1)!;
    expect(lastRound.some((m) => m.role === 'tool' && m.content.includes('budget exhausted'))).toBe(
      true,
    );
  });

  it('a failing service fails its own tool; the answer covers the rest and says what is missing', async () => {
    const connectors = replay();
    const broken: Connectors = {
      ...connectors,
      fraud: {
        recentDecisions: async () => {
          throw new UpstreamError('fraud', '/v1/decisions timed out after 3000 ms');
        },
        openCases: async () => [],
      },
    };
    const { copilot, audit } = await setup(new FakeLlm(), broken);
    const a = await copilot.ask('What is our cash position and are there risky transactions?');
    expect(a.steps.map((s) => [s.tool, s.ok])).toEqual([
      ['get_cash_position', true],
      ['get_fraud_risk', false],
    ]);
    expect(a.answer).toContain('get_fraud_risk is unavailable right now');
    expect(a.answer).toContain('Total cash and bank');
    expect(a.grounding.grounded).toBe(true);
    expect(audit.calls.find((c) => c.tool === 'get_fraud_risk')).toMatchObject({
      status: 'error',
      cacheHit: false,
    });
  });

  it('unknown tools and bad arguments come back to the model as tool errors, not crashes', async () => {
    const llm = new ScriptedLlm([
      () => ({
        content: null,
        toolCalls: [call('drop_all_tables'), call('get_critical_stock', { limit: 'all' })],
      }),
      () => ({ content: 'Sorry, I could not read the data.', toolCalls: [] }),
    ]);
    const { copilot } = await setup(llm);
    const a = await copilot.ask('stock?');
    expect(a.steps.map((s) => s.ok)).toEqual([false, false]);
    expect(a.steps[0]?.error).toMatch(/drop_all_tables/);
    expect(a.answer).toBe('Sorry, I could not read the data.');
  });

  it('out-of-scope questions get the help text without any tool call', async () => {
    const { copilot, audit } = await setup(new FakeLlm());
    const a = await copilot.ask('Write a poem about the sea');
    expect(a.steps).toEqual([]);
    expect(a.answer).toContain('I can answer questions about');
    expect(audit.calls).toEqual([]);
  });

  it.each([
    ['What is our cash position?', ['1,250,000.00', '18.5%']],
    ['Nakit durumumuz ne?', ['1.250.000,00', '%18,5']],
  ])(
    'the hallucinating demo model is caught in both languages (%s)',
    async (question, invented) => {
      const { copilot } = await setup(new HallucinatingDemoLlm());
      const a = await copilot.ask(question);
      expect(a.fallback).toBe(true);
      expect(a.rejectedNumbers).toEqual(invented);
      expect(a.answer).not.toContain('1.250.000');
      expect(a.answer).not.toContain('1,250,000');
      expect(a.grounding.grounded).toBe(true);
    },
  );
});
