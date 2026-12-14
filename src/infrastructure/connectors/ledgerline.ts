import { z } from 'zod';
import { Decimal } from '../../domain/money';
import {
  BankAccountRecon,
  DecisionRecord,
  FraudCase,
  InvoiceException,
  ProcurementOverview,
  StockAlert,
  TrialBalance,
} from '../../domain/snapshots';
import {
  FraudPort,
  InventoryPort,
  LedgerPort,
  ProcurementPort,
  ReconciliationPort,
} from '../../application/ports';
import { HttpJson } from './http';

/**
 * Adapters for the five Ledgerline services. Each zod schema is the slice of the service's public API contract the
 * copilot depends on (taken from those services' controllers); a breaking change upstream fails loudly here.
 */
const decimalText = z.string().regex(/^-?\d+(\.\d+)?$/);

// ---- ledger-core (day 01) -------------------------------------------------------------------------------------------
const trialBalanceSchema = z.object({
  baseCurrency: z.string(),
  refreshedAt: z.string().nullable(),
  rows: z.array(
    z.object({
      code: z.string(),
      name: z.string(),
      type: z.enum(['asset', 'liability', 'equity', 'revenue', 'expense']),
      currency: z.string(),
      balance: decimalText,
      baseDebitTotal: decimalText,
      baseCreditTotal: decimalText,
    }),
  ),
});

export class LedgerConnector implements LedgerPort {
  constructor(private readonly http: HttpJson) {}

  async trialBalance(): Promise<TrialBalance> {
    // live=true aggregates the ledger now instead of reading the materialized view (which may be stale)
    const tb = await this.http.get('/reports/trial-balance?live=true', trialBalanceSchema);
    return {
      baseCurrency: tb.baseCurrency,
      refreshedAt: tb.refreshedAt,
      lines: tb.rows.map((r) => ({
        code: r.code,
        name: r.name,
        type: r.type,
        currency: r.currency,
        balance: Decimal.of(r.balance),
        baseDebit: Decimal.of(r.baseDebitTotal),
        baseCredit: Decimal.of(r.baseCreditTotal),
      })),
    };
  }
}

// ---- stockwise (day 05) ---------------------------------------------------------------------------------------------
const lowStockSchema = z.array(
  z.object({
    sku: z.string(),
    name: z.string(),
    onHand: z.number(),
    reorderPoint: z.number(),
    status: z.enum(['OUT_OF_STOCK', 'CRITICAL', 'OK']),
    daysOfCover: z.number().nullable(),
    suggestedReorderPoint: z.number().nullable(),
  }),
);

export class InventoryConnector implements InventoryPort {
  constructor(private readonly http: HttpJson) {}

  async lowStock(): Promise<StockAlert[]> {
    return this.http.get('/alerts/low-stock', lowStockSchema);
  }
}

// ---- reconcile-ai (day 10) ------------------------------------------------------------------------------------------
const reconAccountsSchema = z.array(z.object({ id: z.number().int() }));
const side = z.object({
  total: z.number(),
  matched: z.number(),
  unmatched: z.number(),
  unmatchedAmount: decimalText,
});
const reconSummarySchema = z.object({
  account: z.object({ id: z.number().int(), name: z.string(), currency: z.string() }),
  bank: side,
  ledger: side,
  groups: z.record(z.number()),
  lastRun: z.object({ startedAt: z.string() }).nullable(),
});

export class ReconciliationConnector implements ReconciliationPort {
  constructor(private readonly http: HttpJson) {}

  async accounts(): Promise<BankAccountRecon[]> {
    const accounts = await this.http.get('/accounts', reconAccountsSchema);
    const summaries = await Promise.all(
      accounts.map((a) => this.http.get(`/accounts/${a.id}/summary`, reconSummarySchema)),
    );
    return summaries.map((s) => ({
      accountId: s.account.id,
      name: s.account.name,
      currency: s.account.currency,
      bankUnmatched: s.bank.unmatched,
      bankUnmatchedAmount: Decimal.of(s.bank.unmatchedAmount),
      ledgerUnmatched: s.ledger.unmatched,
      ledgerUnmatchedAmount: Decimal.of(s.ledger.unmatchedAmount),
      pendingReview: s.groups['pending_review'] ?? 0,
      autoMatched: s.groups['auto_matched'] ?? 0,
      lastRunAt: s.lastRun?.startedAt ?? null,
    }));
  }
}

// ---- fraudshield (day 11) -------------------------------------------------------------------------------------------
const decision = z.enum(['approve', 'review', 'decline']);
const decisionsSchema = z.array(
  z.object({
    txn_id: z.string(),
    decision,
    score: z.number(),
    amount: z.number(),
    decided_at: z.string(),
  }),
);
const casesSchema = z.array(
  z.object({
    id: z.number().int(),
    txn_id: z.string(),
    priority: z.number(),
    decision,
    score: z.number(),
    reasons: z.array(z.string()),
    transaction: z.object({ amount: z.number(), channel: z.string(), country: z.string() }),
  }),
);

const MAX_PAGE = 200; // fraudshield's page size limit

export class FraudConnector implements FraudPort {
  constructor(private readonly http: HttpJson) {}

  async recentDecisions(limit: number): Promise<DecisionRecord[]> {
    // Always the service's maximum page, cut locally: one request shape (cacheable, replayable) for every window.
    const rows = await this.http.get(`/v1/decisions?limit=${MAX_PAGE}`, decisionsSchema);
    return rows.slice(0, limit).map((r) => ({
      txnId: r.txn_id,
      decision: r.decision,
      score: r.score,
      amount: Decimal.of(r.amount),
      decidedAt: r.decided_at,
    }));
  }

  async openCases(limit: number): Promise<FraudCase[]> {
    const rows = await this.http.get(`/v1/cases?status=open&limit=${MAX_PAGE}`, casesSchema);
    return rows.slice(0, limit).map((c) => ({
      caseId: c.id,
      txnId: c.txn_id,
      priority: c.priority,
      score: c.score,
      decision: c.decision,
      amount: Decimal.of(c.transaction.amount),
      country: c.transaction.country,
      channel: c.transaction.channel,
      reasons: c.reasons,
    }));
  }
}

// ---- procurepilot (day 13) ------------------------------------------------------------------------------------------
const overviewSchema = z.object({
  poByStatus: z.record(z.number()),
  invoicesByStatus: z.record(z.number()),
  openRfqs: z.number(),
  agentDrafts: z.number(),
});
const invoicesSchema = z.array(
  z.object({
    invoiceNumber: z.string(),
    supplier: z.object({ name: z.string() }),
    poNumber: z.number(),
    currency: z.string(),
    totalMinor: z.number().int(),
    lines: z.array(
      z.object({
        detail: z
          .object({ reasons: z.array(z.string()).optional() })
          .passthrough()
          .nullable()
          .optional(),
      }),
    ),
  }),
);

export class ProcurementConnector implements ProcurementPort {
  constructor(private readonly http: HttpJson) {}

  overview(): Promise<ProcurementOverview> {
    return this.http.get('/v1/reports/overview', overviewSchema);
  }

  async invoiceExceptions(): Promise<InvoiceException[]> {
    const rows = await this.http.get('/v1/invoices?status=exception', invoicesSchema);
    return rows.map((i) => ({
      invoiceNumber: i.invoiceNumber,
      supplier: i.supplier.name,
      poNumber: i.poNumber,
      currency: i.currency,
      total: Decimal.fromMinor(i.totalMinor),
      reasons: [...new Set(i.lines.flatMap((l) => l.detail?.reasons ?? []))],
    }));
  }
}
