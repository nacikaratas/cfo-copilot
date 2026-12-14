/** Provider-neutral chat + tool-calling contract (the OpenAI-compatible shape that Gemini, Groq and Ollama all speak). */
export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export type ChatMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; toolCalls?: ToolCall[] }
  | { role: 'tool'; toolCallId: string; name: string; content: string };

export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface LlmReply {
  content: string | null;
  toolCalls: ToolCall[];
}

export interface LlmProvider {
  readonly name: string;
  complete(messages: ChatMessage[], tools: ToolSpec[]): Promise<LlmReply>;
}

/** The six read-only tools the MCP server exposes. */
export const TOOL_NAMES = [
  'get_cash_position',
  'get_profit_and_loss',
  'get_critical_stock',
  'get_reconciliation_status',
  'get_fraud_risk',
  'get_procurement_pipeline',
] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

export function isToolName(name: string): name is ToolName {
  return (TOOL_NAMES as readonly string[]).includes(name);
}
