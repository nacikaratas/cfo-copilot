import { Decimal } from '../../src/domain/money';
import { TrialBalance } from '../../src/domain/snapshots';
import {
  buildCashPosition,
  buildCriticalStock,
  buildFraudRisk,
  buildProcurement,
  buildProfitAndLoss,
  buildReconciliation,
} from '../../src/domain/tool-results';

const d = Decimal.of;
const line = (
  code: string,
  name: string,
  type: TrialBalance['lines'][number]['type'],
  debit: string,
  credit: string,
  currency = 'TRY',
  balance?: string,
) => ({
  code,
  name,
  type,
  currency,
  baseDebit: d(debit),
  baseCredit: d(credit),
  balance: d(balance ?? d(debit).subtract(d(credit)).toString()),
});
const tb: TrialBalance = {
  baseCurrency: 'TRY',
  refreshedAt: null,
  lines: [
    line('1010', 'Bank', 'asset', '280000', '113500'),
    line('1000', 'Cash', 'asset', '3700.50', '500'),
    line('1020', 'USD bank', 'asset', '63150', '0', 'USD', '1500'),
    line('1030', 'Overdraft line', 'asset', '0', '1200'),
    line('1200', 'Receivables', 'asset', '48000', '30000'),
    line('4000', 'Sales', 'revenue', '0', '50000'),
    line('5000', 'Rent', 'expense', '18000', '0'),
    line('5100', 'Wages', 'expense', '9000', '0'),
    line('5200', 'Unused', 'expense', '0', '0'),
  ],
};

describe('tool result builders', () => {
  it('cash position: 10xx asset accounts only, base total at booking rates, overdrawn flagged', () => {
    const r = buildCashPosition(tb);
    expect(r.accounts.map((a) => a.code)).toEqual(['1000', '1010', '1020', '1030']);
    expect(r.totalBase).toBe('231650.50');
    expect(r.accounts[2]).toEqual({
      code: '1020',
      name: 'USD bank',
      currency: 'USD',
      balance: '1500.00',
      baseBalance: '63150.00',
    });
    expect(r.overdrawn).toEqual(['1030']);
  });

  it('profit and loss: revenue credit-normal, expenses debit-normal, margin, top expenses without zeros', () => {
    const r = buildProfitAndLoss(tb);
    expect(r).toMatchObject({
      revenue: '50000.00',
      expenses: '27000.00',
      netIncome: '23000.00',
      marginPct: '46.0',
    });
    expect(r.topExpenses.map((e) => e.code)).toEqual(['5000', '5100']);
    expect(buildProfitAndLoss({ ...tb, lines: [] }).marginPct).toBeNull();
  });

  it('critical stock: out-of-stock first, then by days of cover, OK items dropped, limit applied', () => {
    const r = buildCriticalStock(
      [
        {
          sku: 'B',
          name: 'b',
          status: 'CRITICAL',
          onHand: 5,
          reorderPoint: 10,
          daysOfCover: 9.123,
          suggestedReorderPoint: 12,
        },
        {
          sku: 'A',
          name: 'a',
          status: 'CRITICAL',
          onHand: 1,
          reorderPoint: 10,
          daysOfCover: 2,
          suggestedReorderPoint: null,
        },
        {
          sku: 'Z',
          name: 'z',
          status: 'OUT_OF_STOCK',
          onHand: 0,
          reorderPoint: 3,
          daysOfCover: null,
          suggestedReorderPoint: null,
        },
        {
          sku: 'C',
          name: 'c',
          status: 'CRITICAL',
          onHand: 4,
          reorderPoint: 4,
          daysOfCover: null,
          suggestedReorderPoint: null,
        },
        {
          sku: 'OK',
          name: 'ok',
          status: 'OK',
          onHand: 50,
          reorderPoint: 4,
          daysOfCover: 30,
          suggestedReorderPoint: null,
        },
      ],
      3,
    );
    expect(r.outOfStock).toBe(1);
    expect(r.critical).toBe(3);
    expect(r.items.map((i) => i.sku)).toEqual(['Z', 'A', 'B']);
    expect(r.items[2]?.daysOfCover).toBe(9.1);
  });

  it('reconciliation: totals across accounts', () => {
    const acct = (id: number, bank: number, ledger: number, pending: number) => ({
      accountId: id,
      name: `A${id}`,
      currency: 'TRY',
      bankUnmatched: bank,
      bankUnmatchedAmount: d('10.5'),
      ledgerUnmatched: ledger,
      ledgerUnmatchedAmount: d('-3'),
      pendingReview: pending,
      autoMatched: 1,
      lastRunAt: null,
    });
    const r = buildReconciliation([acct(1, 16, 14, 29), acct(2, 1, 0, 2)]);
    expect(r.totals).toEqual({
      bankUnmatched: 17,
      ledgerUnmatched: 14,
      pendingReview: 31,
      autoMatched: 2,
    });
    expect(r.accounts[0]).toMatchObject({
      bankUnmatchedAmount: '10.50',
      ledgerUnmatchedAmount: '-3.00',
    });
  });

  it('fraud risk: decision mix, declined amount, cases by priority then score', () => {
    const dec = (decision: 'approve' | 'review' | 'decline', amount: number) => ({
      txnId: 't',
      decision,
      score: 0.5,
      amount: d(amount),
      decidedAt: '',
    });
    const c = (caseId: number, priority: number, score: number) => ({
      caseId,
      txnId: `t${caseId}`,
      priority,
      score,
      decision: 'review' as const,
      amount: d(100),
      country: 'TR',
      channel: 'pos',
      reasons: ['A', 'B', 'C', 'D'],
    });
    const r = buildFraudRisk(
      [dec('decline', 10.25), dec('decline', 0.5), dec('review', 3), dec('approve', 1)],
      [c(1, 0.2, 0.2), c(2, 0.9, 0.1), c(3, 0.9, 0.95)],
      2,
    );
    expect(r.window).toEqual({ decisions: 4, declined: 2, review: 1, approved: 1 });
    expect(r.declinedAmount).toBe('10.75');
    expect(r.openCases).toBe(3);
    expect(r.topCases.map((x) => x.caseId)).toEqual([3, 2]);
    expect(r.topCases[0]?.reasons).toEqual(['A', 'B', 'C']);
  });

  it('procurement: approvals, open POs, exception totals per currency, largest first', () => {
    const exc = (n: string, total: number, currency: string) => ({
      invoiceNumber: n,
      supplier: 'S',
      poNumber: 1,
      currency,
      total: Decimal.fromMinor(total),
      reasons: ['price'],
    });
    const r = buildProcurement(
      {
        poByStatus: { pending_approval: 2, issued: 3, partially_received: 1, received: 9 },
        invoicesByStatus: {},
        openRfqs: 1,
        agentDrafts: 4,
      },
      [exc('I-1', 1000, 'EUR'), exc('I-2', 250000, 'EUR'), exc('I-3', 999, 'TRY')],
    );
    expect(r).toMatchObject({ awaitingApproval: 2, issuedOpen: 4, openRfqs: 1, agentDrafts: 4 });
    expect(r.exceptions).toEqual({ count: 3, byCurrency: { EUR: '2510.00', TRY: '9.99' } });
    expect(r.invoiceExceptions.map((i) => i.invoiceNumber)).toEqual(['I-2', 'I-1', 'I-3']);
    expect(
      buildProcurement({ poByStatus: {}, invoicesByStatus: {}, openRfqs: 0, agentDrafts: 0 }, [])
        .awaitingApproval,
    ).toBe(0);
  });
});
