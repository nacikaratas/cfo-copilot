import {
  BankAccountRecon,
  DecisionRecord,
  FraudCase,
  InvoiceException,
  ProcurementOverview,
  ServiceName,
  StockAlert,
  TrialBalance,
} from '../domain/snapshots';

// ---- connectors to the Ledgerline services ---------------------------------------------------------------------------
export type ConnectorMode = 'live' | 'replay';

export interface LedgerPort {
  trialBalance(): Promise<TrialBalance>;
}
export interface InventoryPort {
  lowStock(): Promise<StockAlert[]>;
}
export interface ReconciliationPort {
  accounts(): Promise<BankAccountRecon[]>;
}
export interface FraudPort {
  recentDecisions(limit: number): Promise<DecisionRecord[]>;
  openCases(limit: number): Promise<FraudCase[]>;
}
export interface ProcurementPort {
  overview(): Promise<ProcurementOverview>;
  invoiceExceptions(): Promise<InvoiceException[]>;
}

export interface Connectors {
  mode: ConnectorMode;
  ledger: LedgerPort;
  inventory: InventoryPort;
  reconciliation: ReconciliationPort;
  fraud: FraudPort;
  procurement: ProcurementPort;
  /** Cheap liveness probe per service (GET /health). */
  health(service: ServiceName): Promise<{ ok: boolean; latencyMs: number; error?: string }>;
}

// ---- persistence -----------------------------------------------------------------------------------------------------
export type Caller = 'copilot' | 'mcp-http' | 'mcp-stdio' | 'api';
export type CallStatus = 'ok' | 'error';

export interface ToolCallRecord {
  conversationId: string | null;
  caller: Caller;
  tool: string;
  args: Record<string, unknown>;
  status: CallStatus;
  source: ConnectorMode;
  cacheHit: boolean;
  latencyMs: number;
  error: string | null;
}

export interface AuditLog {
  record(call: ToolCallRecord): Promise<void>;
}

export interface ToolSlo {
  tool: string;
  calls: number;
  errors: number;
  errorRatePct: number;
  cacheHitPct: number;
  p50Ms: number;
  p95Ms: number;
  lastCallAt: string | null;
}

export interface AuditQueries {
  slo(sinceHours: number): Promise<ToolSlo[]>;
}

/**
 * Read-through cache shared by every API replica: a miss takes a transaction-scoped advisory lock on the key, so
 * concurrent identical calls reach the upstream service once (single flight across processes).
 */
export interface ToolCache {
  getOrLoad<T>(
    tool: string,
    args: Record<string, unknown>,
    ttlSeconds: number,
    load: () => Promise<T>,
  ): Promise<{ value: T; hit: boolean }>;
}

export interface StoredMessage {
  id: number;
  role: 'user' | 'assistant';
  content: string;
  grounded: boolean | null;
  trace: unknown;
  createdAt: string;
}

export interface ConversationSummary {
  id: string;
  title: string;
  messages: number;
  updatedAt: string;
}

export interface ConversationRepository {
  create(title: string): Promise<string>;
  exists(id: string): Promise<boolean>;
  append(conversationId: string, message: Omit<StoredMessage, 'id' | 'createdAt'>): Promise<number>;
  history(conversationId: string): Promise<StoredMessage[]>;
  list(limit: number): Promise<ConversationSummary[]>;
}

// ---- time ------------------------------------------------------------------------------------------------------------
export interface Clock {
  now(): Date;
}
export const systemClock: Clock = { now: () => new Date() };
