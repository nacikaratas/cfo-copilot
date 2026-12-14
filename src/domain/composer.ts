import { ToolName } from './agent';
import { Decimal, formatAmount, Lang } from './money';
import {
  CashPositionResult,
  CriticalStockResult,
  FraudRiskResult,
  ProcurementResult,
  ProfitAndLossResult,
  ReconciliationResult,
} from './tool-results';

/**
 * Deterministic answer writer. It is the offline model's voice and also the fallback whenever a real model's answer
 * fails the grounding check: every number it prints is copied from a tool result.
 */
export type ToolOutcome =
  { tool: ToolName; ok: true; result: unknown } | { tool: ToolName; ok: false; error: string };

const T = {
  en: {
    cash: 'Cash position',
    pnl: 'Profit and loss',
    stock: 'Inventory',
    recon: 'Bank reconciliation',
    fraud: 'Fraud risk',
    procure: 'Procurement',
    attention: 'Needs attention',
    unavailable: (tool: string, e: string) =>
      `${tool} is unavailable right now (${e}); the rest of the answer does not depend on it.`,
    total: (v: string, c: string) => `Total cash and bank: **${v} ${c}**`,
    acct: (n: string, b: string, c: string, base: string, bc: string) =>
      c === bc ? `${n}: ${b} ${c}` : `${n}: ${b} ${c} (≈ ${base} ${bc} at booking rates)`,
    pnlLine: (r: string, e: string, n: string, c: string) =>
      `Revenue ${r} ${c}, expenses ${e} ${c}, net income **${n} ${c}**`,
    margin: (m: string) => `net margin ${m}%`,
    topExp: (n: string, a: string, c: string) => `largest expense: ${n} (${a} ${c})`,
    stockHead: (o: number, c: number) =>
      `${o} item(s) out of stock, ${c} at or below the reorder point`,
    stockItem: (n: string, s: string, h: number, r: number) =>
      `${n} (${s}): ${h} on hand, reorder point ${r}`,
    stockOk: 'No product is at or below its reorder point.',
    reconHead: (b: number, l: number, p: number) =>
      `${b} bank line(s) and ${l} ledger entry(ies) unmatched; ${p} proposed match(es) wait for review`,
    reconAcct: (n: string, a: string, c: string) => `${n}: unmatched bank lines total ${a} ${c}`,
    fraudHead: (n: number, d: number, r: number) =>
      `Last ${n} decisions: ${d} declined, ${r} sent to review`,
    fraudDeclined: (a: string) => `declined amount ${a}`,
    fraudCases: (n: number) => `${n} open case(s) in the analyst queue`,
    fraudCase: (id: number, s: number, a: string, c: string, ch: string) =>
      `case #${id}: score ${s}, amount ${a}, ${ch} in ${c}`,
    procHead: (a: number, o: number, r: number) =>
      `${a} PO(s) awaiting approval, ${o} issued and open, ${r} open RFQ(s)`,
    procExc: (n: number) => `${n} supplier invoice(s) blocked by 3-way matching`,
    procInv: (i: string, s: string, t: string, c: string, why: string) =>
      `${i} from ${s}: ${t} ${c} (${why})`,
    overdrawn: (codes: string) => `overdrawn cash account(s): ${codes}`,
    outOfStock: (names: string) => `out of stock: ${names}`,
    invoiceBlocked: (n: number) => `${n} invoice(s) need an AP decision before payment`,
    caseOpen: (n: number) => `${n} fraud case(s) need an analyst`,
    reviewQueue: (n: number) => `${n} reconciliation match(es) need a reviewer`,
    nothing: 'Nothing urgent in the data I checked.',
    help: 'I can answer questions about cash, profit and loss, inventory, bank reconciliation, fraud risk and procurement. Try: "What is our cash position, are there risky transactions, which stock is critical?"',
  },
  tr: {
    cash: 'Nakit durumu',
    pnl: 'Kâr / zarar',
    stock: 'Stok',
    recon: 'Banka mutabakatı',
    fraud: 'Dolandırıcılık riski',
    procure: 'Satın alma',
    attention: 'Dikkat gerektirenler',
    unavailable: (tool: string, e: string) =>
      `${tool} şu an erişilemiyor (${e}); cevabın geri kalanı ona bağlı değil.`,
    total: (v: string, c: string) => `Toplam kasa ve banka: **${v} ${c}**`,
    acct: (n: string, b: string, c: string, base: string, bc: string) =>
      c === bc ? `${n}: ${b} ${c}` : `${n}: ${b} ${c} (kayıt kurlarıyla ≈ ${base} ${bc})`,
    pnlLine: (r: string, e: string, n: string, c: string) =>
      `Gelir ${r} ${c}, gider ${e} ${c}, net kâr **${n} ${c}**`,
    margin: (m: string) => `net marj %${m}`,
    topExp: (n: string, a: string, c: string) => `en büyük gider: ${n} (${a} ${c})`,
    stockHead: (o: number, c: number) =>
      `${o} ürün stokta yok, ${c} ürün yeniden sipariş noktasında veya altında`,
    stockItem: (n: string, s: string, h: number, r: number) =>
      `${n} (${s}): eldeki ${h}, yeniden sipariş noktası ${r}`,
    stockOk: 'Yeniden sipariş noktasının altında ürün yok.',
    reconHead: (b: number, l: number, p: number) =>
      `${b} banka satırı ve ${l} defter kaydı eşleşmemiş; ${p} önerilen eşleşme onay bekliyor`,
    reconAcct: (n: string, a: string, c: string) =>
      `${n}: eşleşmemiş banka satırları toplamı ${a} ${c}`,
    fraudHead: (n: number, d: number, r: number) =>
      `Son ${n} kararda ${d} ret, ${r} incelemeye gönderildi`,
    fraudDeclined: (a: string) => `reddedilen tutar ${a}`,
    fraudCases: (n: number) => `analist kuyruğunda ${n} açık vaka`,
    fraudCase: (id: number, s: number, a: string, c: string, ch: string) =>
      `vaka #${id}: skor ${String(s).replace('.', ',')}, tutar ${a}, ${c} / ${ch}`,
    procHead: (a: number, o: number, r: number) =>
      `${a} sipariş onay bekliyor, ${o} sipariş açık, ${r} açık teklif talebi`,
    procExc: (n: number) => `3'lü eşleştirmede takılan ${n} tedarikçi faturası`,
    procInv: (i: string, s: string, t: string, c: string, why: string) =>
      `${i} (${s}): ${t} ${c} (${why})`,
    overdrawn: (codes: string) => `eksi bakiyeli nakit hesap(lar): ${codes}`,
    outOfStock: (names: string) => `stokta olmayan: ${names}`,
    invoiceBlocked: (n: number) => `${n} fatura ödeme öncesi muhasebe kararı bekliyor`,
    caseOpen: (n: number) => `${n} dolandırıcılık vakası analist bekliyor`,
    reviewQueue: (n: number) => `${n} mutabakat eşleşmesi onay bekliyor`,
    nothing: 'Kontrol ettiğim verilerde acil bir konu yok.',
    help: 'Nakit, kâr/zarar, stok, banka mutabakatı, dolandırıcılık riski ve satın alma hakkında sorulara cevap verebilirim. Örnek: "Bu ay nakit durumumuz ne, riskli işlem var mı, hangi stoklar kritik?"',
  },
};

const TITLES: Record<ToolName, keyof (typeof T)['en']> = {
  get_cash_position: 'cash',
  get_profit_and_loss: 'pnl',
  get_critical_stock: 'stock',
  get_reconciliation_status: 'recon',
  get_fraud_risk: 'fraud',
  get_procurement_pipeline: 'procure',
};

export function helpText(lang: Lang): string {
  return T[lang].help;
}

export function composeAnswer(outcomes: ToolOutcome[], lang: Lang): string {
  const t = T[lang];
  const money = (v: string) => formatAmount(Decimal.of(v), lang);
  const sections: string[] = [];
  const attention: string[] = [];

  for (const outcome of outcomes) {
    const title = t[TITLES[outcome.tool]] as string;
    if (!outcome.ok) {
      sections.push(`**${title}**\n- ${t.unavailable(outcome.tool, outcome.error)}`);
      continue;
    }
    const lines: string[] = [];
    switch (outcome.tool) {
      case 'get_cash_position': {
        const r = outcome.result as CashPositionResult;
        lines.push(t.total(money(r.totalBase), r.baseCurrency));
        for (const a of r.accounts)
          lines.push(
            t.acct(a.name, money(a.balance), a.currency, money(a.baseBalance), r.baseCurrency),
          );
        if (r.overdrawn.length > 0) attention.push(t.overdrawn(r.overdrawn.join(', ')));
        break;
      }
      case 'get_profit_and_loss': {
        const r = outcome.result as ProfitAndLossResult;
        const head = t.pnlLine(
          money(r.revenue),
          money(r.expenses),
          money(r.netIncome),
          r.baseCurrency,
        );
        lines.push(
          r.marginPct === null
            ? head
            : `${head}; ${t.margin(r.marginPct.replace('.', lang === 'tr' ? ',' : '.'))}`,
        );
        const top = r.topExpenses[0];
        if (top) lines.push(t.topExp(top.name, money(top.amount), r.baseCurrency));
        break;
      }
      case 'get_critical_stock': {
        const r = outcome.result as CriticalStockResult;
        if (r.items.length === 0) {
          lines.push(t.stockOk);
          break;
        }
        lines.push(t.stockHead(r.outOfStock, r.critical));
        for (const i of r.items) lines.push(t.stockItem(i.name, i.sku, i.onHand, i.reorderPoint));
        const out = r.items.filter((i) => i.status === 'OUT_OF_STOCK').map((i) => i.sku);
        if (out.length > 0) attention.push(t.outOfStock(out.join(', ')));
        break;
      }
      case 'get_reconciliation_status': {
        const r = outcome.result as ReconciliationResult;
        lines.push(
          t.reconHead(r.totals.bankUnmatched, r.totals.ledgerUnmatched, r.totals.pendingReview),
        );
        for (const a of r.accounts)
          lines.push(t.reconAcct(a.name, money(a.bankUnmatchedAmount), a.currency));
        if (r.totals.pendingReview > 0) attention.push(t.reviewQueue(r.totals.pendingReview));
        break;
      }
      case 'get_fraud_risk': {
        const r = outcome.result as FraudRiskResult;
        lines.push(
          `${t.fraudHead(r.window.decisions, r.window.declined, r.window.review)}; ${t.fraudDeclined(money(r.declinedAmount))}`,
        );
        lines.push(t.fraudCases(r.openCases));
        for (const c of r.topCases.slice(0, 3))
          lines.push(t.fraudCase(c.caseId, c.score, money(c.amount), c.country, c.channel));
        if (r.openCases > 0) attention.push(t.caseOpen(r.openCases));
        break;
      }
      case 'get_procurement_pipeline': {
        const r = outcome.result as ProcurementResult;
        lines.push(t.procHead(r.awaitingApproval, r.issuedOpen, r.openRfqs));
        if (r.exceptions.count > 0) {
          lines.push(t.procExc(r.exceptions.count));
          for (const i of r.invoiceExceptions)
            lines.push(
              t.procInv(
                i.invoiceNumber,
                i.supplier,
                money(i.total),
                i.currency,
                i.reasons[0] ?? '',
              ),
            );
          attention.push(t.invoiceBlocked(r.exceptions.count));
        }
        break;
      }
    }
    sections.push(`**${title}**\n${lines.map((l) => `- ${l}`).join('\n')}`);
  }

  const summary =
    attention.length > 0 ? attention.map((a) => `- ${a}`).join('\n') : `- ${t.nothing}`;
  return `${sections.join('\n\n')}\n\n**${t.attention}**\n${summary}`;
}
