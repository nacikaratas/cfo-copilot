import { Kysely } from 'kysely';
import { CopilotService } from './application/copilot-service';
import { Connectors } from './application/ports';
import { ToolExecutor } from './application/tool-executor';
import { AppConfig } from './config';
import { LlmProvider } from './domain/agent';
import {
  liveConnectors,
  loadSnapshot,
  replayConnectors,
} from './infrastructure/connectors/factory';
import { Database } from './infrastructure/db/database';
import { PgAuditLog } from './infrastructure/db/pg-audit';
import { PgConversations } from './infrastructure/db/pg-conversations';
import { PgToolCache } from './infrastructure/db/pg-tool-cache';
import { FakeLlm } from './infrastructure/llm/fake-llm';
import { HallucinatingDemoLlm } from './infrastructure/llm/hallucinating-demo-llm';
import { OpenAiCompatLlm } from './infrastructure/llm/openai-compat';
import { McpClientGateway } from './infrastructure/mcp/in-memory-gateway';
import { createMcpServer } from './infrastructure/mcp/server';

/** Composition root: every adapter is chosen here and nowhere else. */
export interface Runtime {
  config: AppConfig;
  connectors: Connectors;
  snapshotCapturedAt: string | null;
  executor: ToolExecutor;
  audit: PgAuditLog;
  cache: PgToolCache;
  conversations: PgConversations;
  gateway: McpClientGateway;
  copilot: CopilotService;
  llm: LlmProvider;
  close(): Promise<void>;
}

export function createLlm(config: AppConfig): LlmProvider {
  if (config.LLM_PROVIDER === 'hallucinating-demo') return new HallucinatingDemoLlm();
  return config.LLM_PROVIDER === 'openai'
    ? new OpenAiCompatLlm({
        baseUrl: config.LLM_BASE_URL,
        apiKey: config.LLM_API_KEY,
        model: config.LLM_MODEL,
        timeoutMs: config.LLM_TIMEOUT_MS,
      })
    : new FakeLlm();
}

export function createConnectors(config: AppConfig): {
  connectors: Connectors;
  capturedAt: string | null;
} {
  if (config.CONNECTOR_MODE === 'replay') {
    const snapshot = loadSnapshot(config.SNAPSHOT_PATH);
    return { connectors: replayConnectors(snapshot), capturedAt: snapshot.capturedAt };
  }
  const urls = {
    ledger: config.LEDGER_URL,
    stock: config.STOCK_URL,
    reconcile: config.RECONCILE_URL,
    fraud: config.FRAUD_URL,
    procure: config.PROCURE_URL,
  };
  return { connectors: liveConnectors(urls, config.CONNECTOR_TIMEOUT_MS), capturedAt: null };
}

export async function createRuntime(options: {
  config: AppConfig;
  db: Kysely<Database>;
  connectors?: Connectors;
  llm?: LlmProvider;
}): Promise<Runtime> {
  const { config, db } = options;
  const built = options.connectors
    ? { connectors: options.connectors, capturedAt: null }
    : createConnectors(config);
  const audit = new PgAuditLog(db);
  const cache = new PgToolCache(db, built.connectors.mode);
  const conversations = new PgConversations(db);
  const executor = new ToolExecutor(built.connectors, cache, audit);
  const gateway = await McpClientGateway.connect(
    createMcpServer(executor, built.connectors, 'copilot'),
  );
  const llm = options.llm ?? createLlm(config);
  return {
    config,
    connectors: built.connectors,
    snapshotCapturedAt: built.capturedAt,
    executor,
    audit,
    cache,
    conversations,
    gateway,
    llm,
    copilot: new CopilotService(llm, gateway, conversations),
    close: () => gateway.close(),
  };
}
