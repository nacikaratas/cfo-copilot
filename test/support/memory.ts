import { randomUUID } from 'node:crypto';
import {
  AuditLog,
  ConversationRepository,
  ConversationSummary,
  StoredMessage,
  ToolCallRecord,
} from '../../src/application/ports';
import { ChatMessage, LlmProvider, LlmReply, ToolSpec } from '../../src/domain/agent';
import { loadSnapshot, replayConnectors } from '../../src/infrastructure/connectors/factory';

export class MemoryAudit implements AuditLog {
  readonly calls: ToolCallRecord[] = [];
  async record(call: ToolCallRecord): Promise<void> {
    this.calls.push(call);
  }
}

export class MemoryConversations implements ConversationRepository {
  readonly data = new Map<string, { title: string; messages: StoredMessage[] }>();
  async create(title: string): Promise<string> {
    const id = randomUUID();
    this.data.set(id, { title, messages: [] });
    return id;
  }
  async exists(id: string): Promise<boolean> {
    return this.data.has(id);
  }
  async append(id: string, m: Omit<StoredMessage, 'id' | 'createdAt'>): Promise<number> {
    const conv = this.data.get(id)!;
    const stored = { ...m, id: conv.messages.length + 1, createdAt: new Date().toISOString() };
    conv.messages.push(stored);
    return stored.id;
  }
  async history(id: string): Promise<StoredMessage[]> {
    return [...(this.data.get(id)?.messages ?? [])];
  }
  async list(): Promise<ConversationSummary[]> {
    return [...this.data.entries()].map(([id, c]) => ({
      id,
      title: c.title,
      messages: c.messages.length,
      updatedAt: '',
    }));
  }
}

/** A model that follows a script: each call returns the next reply (and records what it was shown). */
export class ScriptedLlm implements LlmProvider {
  readonly name = 'scripted';
  readonly seen: ChatMessage[][] = [];
  constructor(
    private readonly replies: ((messages: ChatMessage[], tools: ToolSpec[]) => LlmReply)[],
  ) {}
  async complete(messages: ChatMessage[], tools: ToolSpec[]): Promise<LlmReply> {
    this.seen.push([...messages]);
    const next = this.replies[Math.min(this.seen.length - 1, this.replies.length - 1)]!;
    return next(messages, tools);
  }
}

export const snapshot = () => loadSnapshot('fixtures/ledgerline-snapshot.json');
export const replay = () => replayConnectors(snapshot());
