import { Decimal } from './money';
import {
  BankAccountRecon,
  DecisionRecord,
  FraudCase,
  InvoiceException,
  ProcurementOverview,
  StockAlert,
  TrialBalance,
} from './snapshots';

/**
 * What the MCP tools return: plain JSON (amounts as 2-decimal strings) so any MCP client, or an LLM, can read it.
 * Each builder is a pure function from service snapshots to a tool result.
 */
const CASH_PREFIX = '10'; // chart of accounts: 10xx = cash and bank accounts
const TOP_N = 5;

export interface CashPositionResult {
  baseCurrency: string;
  asOf: string | null;
  totalBase: string;
  accounts: {
    code: string;
    name: string;
    currency: string;
    balance: string;
    baseBalance: string;
  }[];
  overdrawn: string[];
}

export function buildCashPosition(tb: TrialBalance): CashPositionResult {
  const cash = tb.lines
    .filter((l) => l.type === 'asset' && l.code.startsWith(CASH_PREFIX))
    .sort((a, b) => a.code.localeCompare(b.code));
  const base = cash.map((l) => l.baseDebit.subtract(l.baseCredit));
  return {
    baseCurrency: tb.baseCurrency,
    asOf: tb.refreshedAt,
    totalBase: Decimal.sum(base).toFixed2(),
    accounts: cash.map((l, i) => ({
      code: l.code,
      name: l.name,
      currency: l.currency,
      balance: l.balance.toFixed2(),
      baseBalance: (base[i] as Decimal).toFixed2(),
    })),
    overdrawn: cash.filter((_, i) => (base[i] as Decimal).isNegative()).map((l) => l.code),
  };
}

export interface ProfitAndLossResult {
  baseCurrency: string;
  revenue: string;
  expenses: string;
  netIncome: string;
  /** Net margin in percent with one decimal, null without revenue. */
  marginPct: string | null;
  topExpenses: { code: string; name: string; amount: string }[];
}

export function buildProfitAndLoss(tb: TrialBalance): ProfitAndLossResult {
  const net = (type: 'revenue' | 'expense') =>
    tb.lines
      .filter((l) => l.type === type)
      .map((l) => ({
        line: l,
        // Revenue has a credit balance, expense a debit balance; both reported as positive amounts.
        amount:
          type === 'revenue'
            ? l.baseCredit.subtract(l.baseDebit)
            : l.baseDebit.subtract(l.baseCredit),
      }));
  const revenueLines = net('revenue');
  const expenseLines = net('expense');
  const revenue = Decimal.sum(revenueLines.map((r) => r.amount));
  const expenses = Decimal.sum(expenseLines.map((r) => r.amount));
  const netIncome = revenue.subtract(expenses);
  return {
    baseCurrency: tb.baseCurrency,
    revenue: revenue.toFixed2(),
    expenses: expenses.toFixed2(),
    netIncome: netIncome.toFixed2(),
    marginPct: revenue.isZero()
      ? null
      : ((netIncome.toNumber() / revenue.toNumber()) * 100).toFixed(1),
    topExpenses: expenseLines
      .filter((e) => !e.amount.isZero())
      .sort((a, b) => b.amount.compare(a.amount))
      .slice(0, TOP_N)
      .map((e) => ({ code: e.line.code, name: e.line.name, amount: e.amount.toFixed2() })),
  };
}

export interface CriticalStockResult {
  outOfStock: number;
  critical: number;
  items: {
    sku: string;
    name: string;
    status: string;
    onHand: number;
    reorderPoint: number;
    daysOfCover: number | null;
    suggestedReorderPoint: number | null;
  }[];
}

const STATUS_RANK: Record<string, number> = { OUT_OF_STOCK: 0, CRITICAL: 1, OK: 2 };

export function buildCriticalStock(alerts: StockAlert[], limit = 10): CriticalStockResult {
  const flagged = alerts
    .filter((a) => a.status !== 'OK')
    .sort(
      (a, b) =>
        (STATUS_RANK[a.status] ?? 2) - (STATUS_RANK[b.status] ?? 2) ||
        (a.daysOfCover ?? Infinity) - (b.daysOfCover ?? Infinity) ||
        a.sku.localeCompare(b.sku),
    );
  return {
    outOfStock: flagged.filter((a) => a.status === 'OUT_OF_STOCK').length,
    critical: flagged.filter((a) => a.status === 'CRITICAL').length,
    items: flagged.slice(0, limit).map((a) => ({
      sku: a.sku,
      name: a.name,
      status: a.status,
      onHand: a.onHand,
      reorderPoint: a.reorderPoint,
      daysOfCover: a.daysOfCover === null ? null : Math.round(a.daysOfCover * 10) / 10,
      suggestedReorderPoint: a.suggestedReorderPoint,
    })),
  };
}

export interface ReconciliationResult {
  totals: {
    bankUnmatched: number;
    ledgerUnmatched: number;
    pendingReview: number;
    autoMatched: number;
  };
  accounts: {
    accountId: number;
    name: string;
    currency: string;
    bankUnmatched: number;
    bankUnmatchedAmount: string;
    ledgerUnmatched: number;
    ledgerUnmatchedAmount: string;
    pendingReview: number;
    lastRunAt: string | null;
  }[];
}

export function buildReconciliation(accounts: BankAccountRecon[]): ReconciliationResult {
  const total = (pick: (a: BankAccountRecon) => number) =>
    accounts.reduce((s, a) => s + pick(a), 0);
  return {
    totals: {
      bankUnmatched: total((a) => a.bankUnmatched),
      ledgerUnmatched: total((a) => a.ledgerUnmatched),
      pendingReview: total((a) => a.pendingReview),
      autoMatched: total((a) => a.autoMatched),
    },
    accounts: accounts.map((a) => ({
      accountId: a.accountId,
      name: a.name,
      currency: a.currency,
      bankUnmatched: a.bankUnmatched,
      bankUnmatchedAmount: a.bankUnmatchedAmount.toFixed2(),
      ledgerUnmatched: a.ledgerUnmatched,
      ledgerUnmatchedAmount: a.ledgerUnmatchedAmount.toFixed2(),
      pendingReview: a.pendingReview,
      lastRunAt: a.lastRunAt,
    })),
  };
}

export interface FraudRiskResult {
  window: { decisions: number; declined: number; review: number; approved: number };
  declinedAmount: string;
  openCases: number;
  topCases: {
    caseId: number;
    txnId: string;
    priority: number;
    score: number;
    amount: string;
    country: string;
    channel: string;
    reasons: string[];
  }[];
}

export function buildFraudRisk(
  decisions: DecisionRecord[],
  cases: FraudCase[],
  limit = TOP_N,
): FraudRiskResult {
  const count = (d: string) => decisions.filter((x) => x.decision === d).length;
  return {
    window: {
      decisions: decisions.length,
      declined: count('decline'),
      review: count('review'),
      approved: count('approve'),
    },
    declinedAmount: Decimal.sum(
      decisions.filter((d) => d.decision === 'decline').map((d) => d.amount),
    ).toFixed2(),
    openCases: cases.length,
    topCases: [...cases]
      .sort((a, b) => b.priority - a.priority || b.score - a.score || a.caseId - b.caseId)
      .slice(0, limit)
      .map((c) => ({
        caseId: c.caseId,
        txnId: c.txnId,
        priority: c.priority,
        score: Math.round(c.score * 1000) / 1000,
        amount: c.amount.toFixed2(),
        country: c.country,
        channel: c.channel,
        reasons: c.reasons.slice(0, 3),
      })),
  };
}

export interface ProcurementResult {
  awaitingApproval: number;
  issuedOpen: number;
  openRfqs: number;
  agentDrafts: number;
  exceptions: { count: number; byCurrency: Record<string, string> };
  invoiceExceptions: {
    invoiceNumber: string;
    supplier: string;
    poNumber: number;
    total: string;
    currency: string;
    reasons: string[];
  }[];
}

export function buildProcurement(
  overview: ProcurementOverview,
  exceptions: InvoiceException[],
): ProcurementResult {
  const po = (status: string) => overview.poByStatus[status] ?? 0;
  const byCurrency: Record<string, Decimal> = {};
  for (const e of exceptions)
    byCurrency[e.currency] = (byCurrency[e.currency] ?? Decimal.zero()).add(e.total);
  return {
    awaitingApproval: po('pending_approval'),
    issuedOpen: po('issued') + po('partially_received'),
    openRfqs: overview.openRfqs,
    agentDrafts: overview.agentDrafts,
    exceptions: {
      count: exceptions.length,
      byCurrency: Object.fromEntries(Object.entries(byCurrency).map(([c, v]) => [c, v.toFixed2()])),
    },
    invoiceExceptions: [...exceptions]
      .sort((a, b) => b.total.compare(a.total))
      .slice(0, TOP_N)
      .map((e) => ({
        invoiceNumber: e.invoiceNumber,
        supplier: e.supplier,
        poNumber: e.poNumber,
        total: e.total.toFixed2(),
        currency: e.currency,
        reasons: e.reasons.slice(0, 3),
      })),
  };
}
