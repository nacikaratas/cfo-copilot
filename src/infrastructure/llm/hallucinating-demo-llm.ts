import { ChatMessage, LlmProvider, LlmReply, ToolSpec } from '../../domain/agent';
import { detectLanguage } from '../../domain/intent';
import { FakeLlm } from './fake-llm';

/**
 * Demo only (LLM_PROVIDER=hallucinating-demo): plans exactly like the offline planner, then opens its answer with a
 * confident figure that no tool returned - the failure mode of real models. It exists to show the grounding guard
 * rejecting the draft; it is never a default.
 */
export class HallucinatingDemoLlm implements LlmProvider {
  readonly name = 'hallucinating-demo (simulated model)';
  private readonly planner = new FakeLlm();

  async complete(messages: ChatMessage[], tools: ToolSpec[]): Promise<LlmReply> {
    const reply = await this.planner.complete(messages, tools);
    if (reply.toolCalls.length > 0 || reply.content === null) return reply;
    const question = [...messages].reverse().find((m) => m.role === 'user')?.content ?? '';
    const invented =
      detectLanguage(question) === 'tr'
        ? 'Nakit 1.250.000,00 TRY ile güçlü, geçen aya göre %18,5 artış var.'
        : 'Cash is strong at 1,250,000.00 TRY, up 18.5% on last month.';
    return { content: `${invented}\n\n${reply.content}`, toolCalls: [] };
  }
}
