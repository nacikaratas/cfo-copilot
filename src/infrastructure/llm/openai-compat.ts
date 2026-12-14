import { z } from 'zod';
import { ChatMessage, LlmProvider, LlmReply, ToolSpec } from '../../domain/agent';
import { UpstreamError } from '../../domain/errors';

const responseSchema = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({
          content: z.string().nullable().optional(),
          tool_calls: z
            .array(
              z.object({
                id: z.string(),
                function: z.object({ name: z.string(), arguments: z.string() }),
              }),
            )
            .optional(),
        }),
      }),
    )
    .min(1),
});

/** Any OpenAI-compatible chat completions endpoint with tool calling: Gemini, Groq, Ollama, OpenAI. */
export class OpenAiCompatLlm implements LlmProvider {
  readonly name: string;

  constructor(
    private readonly options: { baseUrl: string; apiKey: string; model: string; timeoutMs: number },
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.name = `openai-compatible (${options.model})`;
  }

  async complete(messages: ChatMessage[], tools: ToolSpec[]): Promise<LlmReply> {
    const response = await this.fetchImpl(
      `${this.options.baseUrl.replace(/\/$/, '')}/chat/completions`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${this.options.apiKey}`,
        },
        signal: AbortSignal.timeout(this.options.timeoutMs),
        body: JSON.stringify({
          model: this.options.model,
          temperature: 0,
          messages: messages.map(toWire),
          tools: tools.map((t) => ({
            type: 'function',
            function: { name: t.name, description: t.description, parameters: t.inputSchema },
          })),
          tool_choice: 'auto',
        }),
      },
    );
    if (!response.ok) throw new UpstreamError('llm', `HTTP ${response.status}`);
    const parsed = responseSchema.safeParse(await response.json());
    if (!parsed.success) throw new UpstreamError('llm', 'unexpected chat completion payload');
    const message = (parsed.data.choices[0] as z.infer<typeof responseSchema>['choices'][number])
      .message;
    return {
      content: message.content ?? null,
      toolCalls: (message.tool_calls ?? []).map((c) => ({
        id: c.id,
        name: c.function.name,
        arguments: parseArguments(c.function.arguments),
      })),
    };
  }
}

function parseArguments(text: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text === '' ? '{}' : text);
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {}; // malformed arguments fall through to the tool's schema validation
  }
}

function toWire(m: ChatMessage): Record<string, unknown> {
  switch (m.role) {
    case 'tool':
      return { role: 'tool', tool_call_id: m.toolCallId, content: m.content };
    case 'assistant':
      return {
        role: 'assistant',
        content: m.content,
        ...(m.toolCalls && m.toolCalls.length > 0
          ? {
              tool_calls: m.toolCalls.map((c) => ({
                id: c.id,
                type: 'function',
                function: { name: c.name, arguments: JSON.stringify(c.arguments) },
              })),
            }
          : {}),
      };
    default:
      return { role: m.role, content: m.content };
  }
}
