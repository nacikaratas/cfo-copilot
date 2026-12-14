import { Decimal } from './money';

/**
 * Domain view of what each Ledgerline service reports. Connectors translate the services' HTTP payloads into these
 * shapes; everything below this line is pure and unit-tested without any service running.
 */
export type ServiceName = 'ledger' | 'stock' | 'reconcile' | 'fraud' | 'procure';
export const SERVICES: readonly ServiceName[] = [
  'ledger',
  'stock',
  'reconcile',
  'fraud',
  'procure',
];

export type AccountType = 'asset' | 'liability' | 'equity' | 'revenue' | 'expense';

export interface TrialBalanceLine {
  code: string;
  name: string;
  type: AccountType;
  currency: string;
  /** Net debit - credit in the account's own currency. */
  balance: Decimal;
  baseDebit: Decimal;
  baseCredit: Decimal;
}

export interface TrialBalance {
  baseCurrency: string;
  refreshedAt: string | null;
  lines: TrialBalanceLine[];
}

export type StockStatus = 'OUT_OF_STOCK' | 'CRITICAL' | 'OK';

export interface StockAlert {
  sku: string;
  name: string;
  status: StockStatus;
  onHand: number;
  reorderPoint: number;
  daysOfCover: number | null;
  suggestedReorderPoint: number | null;
}

export interface BankAccountRecon {
  accountId: number;
  name: string;
  currency: string;
  bankUnmatched: number;
  bankUnmatchedAmount: Decimal;
  ledgerUnmatched: number;
  ledgerUnmatchedAmount: Decimal;
  pendingReview: number;
  autoMatched: number;
  lastRunAt: string | null;
}

export type FraudDecision = 'approve' | 'review' | 'decline';

export interface DecisionRecord {
  txnId: string;
  decision: FraudDecision;
  score: number;
  amount: Decimal;
  decidedAt: string;
}

export interface FraudCase {
  caseId: number;
  txnId: string;
  priority: number;
  score: number;
  decision: FraudDecision;
  amount: Decimal;
  country: string;
  channel: string;
  reasons: string[];
}

export interface ProcurementOverview {
  poByStatus: Record<string, number>;
  invoicesByStatus: Record<string, number>;
  openRfqs: number;
  agentDrafts: number;
}

export interface InvoiceException {
  invoiceNumber: string;
  supplier: string;
  poNumber: number;
  currency: string;
  total: Decimal;
  reasons: string[];
}

/** Builds a value per service with full type coverage (no partial records). */
export function perService<T>(make: (service: ServiceName) => T): Record<ServiceName, T> {
  return {
    ledger: make('ledger'),
    stock: make('stock'),
    reconcile: make('reconcile'),
    fraud: make('fraud'),
    procure: make('procure'),
  };
}
