import { ChatMessage, isToolName, LlmProvider, LlmReply, ToolSpec } from '../../domain/agent';
import { composeAnswer, helpText, ToolOutcome } from '../../domain/composer';
import { detectLanguage, routeQuestion } from '../../domain/intent';

/**
 * Deterministic offline "model" (no API key needed). It drives the same tool-calling loop a real model would:
 * round 1 asks for the tools the question needs (keyword routing), round 2 writes the answer from their results.
 */
export class FakeLlm implements LlmProvider {
  readonly name = 'fake (offline planner)';
  private counter = 0;

  async complete(messages: ChatMessage[], tools: ToolSpec[]): Promise<LlmReply> {
    const lastUser = messages.map((m) => m.role).lastIndexOf('user');
    const question = (messages[lastUser] as { content: string } | undefined)?.content ?? '';
    const lang = detectLanguage(question);
    const results = messages
      .slice(lastUser + 1)
      .filter((m): m is Extract<ChatMessage, { role: 'tool' }> => m.role === 'tool');

    if (results.length > 0) {
      const outcomes: ToolOutcome[] = results
        .filter((r) => isToolName(r.name))
        .map((r) => {
          const body = JSON.parse(r.content) as { error?: string };
          return (
            typeof body.error === 'string' && Object.keys(body).length === 1
              ? { tool: r.name, ok: false, error: body.error }
              : { tool: r.name, ok: true, result: body }
          ) as ToolOutcome;
        });
      return { content: composeAnswer(outcomes, lang), toolCalls: [] };
    }

    const available = new Set(tools.map((t) => t.name));
    const wanted = routeQuestion(question).filter((t) => available.has(t));
    if (wanted.length === 0) return { content: helpText(lang), toolCalls: [] };
    return {
      content: null,
      toolCalls: wanted.map((name) => ({ id: `call_${++this.counter}`, name, arguments: {} })),
    };
  }
}
