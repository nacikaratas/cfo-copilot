import { OpenAiCompatLlm } from '../../src/infrastructure/llm/openai-compat';
import { loadConfig } from '../../src/config';

describe('OpenAI-compatible adapter (wire format, no network)', () => {
  const opts = { baseUrl: 'https://llm.example/v1/', apiKey: 'k', model: 'm', timeoutMs: 1000 };

  it('sends tools as functions and maps tool calls back, including malformed arguments', async () => {
    let sent: { url: string; body: Record<string, unknown>; auth: string } | null = null;
    const fetchImpl = (async (url: string, init: RequestInit) => {
      sent = {
        url,
        body: JSON.parse(String(init.body)),
        auth: (init.headers as Record<string, string>).authorization!,
      };
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: null,
                tool_calls: [
                  { id: 'a', function: { name: 'get_cash_position', arguments: '{}' } },
                  { id: 'b', function: { name: 'get_critical_stock', arguments: '{"limit":3}' } },
                  { id: 'c', function: { name: 'get_fraud_risk', arguments: 'not json' } },
                ],
              },
            },
          ],
        }),
      );
    }) as unknown as typeof fetch;
    const llm = new OpenAiCompatLlm(opts, fetchImpl);
    const reply = await llm.complete(
      [
        { role: 'system', content: 's' },
        { role: 'user', content: 'q' },
        {
          role: 'assistant',
          content: null,
          toolCalls: [{ id: 'x', name: 't', arguments: { a: 1 } }],
        },
        { role: 'tool', toolCallId: 'x', name: 't', content: '{}' },
      ],
      [{ name: 'get_cash_position', description: 'd', inputSchema: { type: 'object' } }],
    );
    expect(sent!.url).toBe('https://llm.example/v1/chat/completions');
    expect(sent!.auth).toBe('Bearer k');
    expect(sent!.body).toMatchObject({
      model: 'm',
      temperature: 0,
      tools: [
        {
          type: 'function',
          function: { name: 'get_cash_position', parameters: { type: 'object' } },
        },
      ],
      messages: [
        { role: 'system' },
        { role: 'user' },
        {
          role: 'assistant',
          tool_calls: [
            { id: 'x', type: 'function', function: { name: 't', arguments: '{"a":1}' } },
          ],
        },
        { role: 'tool', tool_call_id: 'x', content: '{}' },
      ],
    });
    expect(reply.toolCalls).toEqual([
      { id: 'a', name: 'get_cash_position', arguments: {} },
      { id: 'b', name: 'get_critical_stock', arguments: { limit: 3 } },
      { id: 'c', name: 'get_fraud_risk', arguments: {} },
    ]);
    expect(llm.name).toBe('openai-compatible (m)');
  });

  it('fails clearly on HTTP errors and odd payloads', async () => {
    const err = new OpenAiCompatLlm(
      opts,
      (async () => new Response('{}', { status: 429 })) as unknown as typeof fetch,
    );
    await expect(err.complete([], [])).rejects.toThrow('llm: HTTP 429');
    const odd = new OpenAiCompatLlm(
      opts,
      (async () => new Response('{"choices":[]}')) as unknown as typeof fetch,
    );
    await expect(odd.complete([], [])).rejects.toThrow('unexpected chat completion payload');
  });

  it('config refuses the openai provider without a key and bad modes', () => {
    expect(() => loadConfig({ DATABASE_URL: 'postgres://x/y', LLM_PROVIDER: 'openai' })).toThrow(
      /needs LLM_API_KEY/,
    );
    expect(() => loadConfig({ DATABASE_URL: 'postgres://x/y', CONNECTOR_MODE: 'mock' })).toThrow(
      /CONNECTOR_MODE/,
    );
    expect(loadConfig({ DATABASE_URL: 'postgres://x/y' })).toMatchObject({
      CONNECTOR_MODE: 'replay',
      LLM_PROVIDER: 'fake',
      PORT: 3020,
    });
  });
});
