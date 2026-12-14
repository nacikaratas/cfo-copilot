import { z } from 'zod';
import { ToolName } from '../domain/agent';
import {
  buildCashPosition,
  buildCriticalStock,
  buildFraudRisk,
  buildProcurement,
  buildProfitAndLoss,
  buildReconciliation,
} from '../domain/tool-results';
import { Connectors } from './ports';

/**
 * The MCP tool catalogue: one place that defines each tool's name, description (what the model reads to choose it),
 * input schema, cache lifetime and how it is computed from the connectors. All tools are read-only.
 */
export interface ToolDefinition<Shape extends z.ZodRawShape = z.ZodRawShape> {
  name: ToolName;
  title: string;
  description: string;
  input: Shape;
  /** How long a result may be served from the shared cache. Money moves slowly; fraud decisions do not. */
  ttlSeconds: number;
  run(connectors: Connectors, args: z.infer<z.ZodObject<Shape>>): Promise<unknown>;
}

const limit = (max: number, fallback: number) =>
  z
    .number()
    .int()
    .min(1)
    .max(max)
    .default(fallback)
    .describe(`Maximum rows to return (1-${max}, default ${fallback})`);

function define<Shape extends z.ZodRawShape>(def: ToolDefinition<Shape>): ToolDefinition {
  return def as unknown as ToolDefinition;
}

export const TOOL_CATALOG: readonly ToolDefinition[] = [
  define({
    name: 'get_cash_position',
    title: 'Cash position',
    description:
      'Cash and bank balances from the double-entry ledger (accounts 10xx), per account in its own currency and in ' +
      'the base currency at booking rates, with the total. Use for questions about cash, liquidity or bank balances.',
    input: {},
    ttlSeconds: 60,
    run: async (c) => buildCashPosition(await c.ledger.trialBalance()),
  }),
  define({
    name: 'get_profit_and_loss',
    title: 'Profit and loss',
    description:
      'Revenue, expenses, net income and net margin from the ledger trial balance, with the largest expense accounts. ' +
      'Use for profit, loss, revenue, expense or margin questions.',
    input: {},
    ttlSeconds: 60,
    run: async (c) => buildProfitAndLoss(await c.ledger.trialBalance()),
  }),
  define({
    name: 'get_critical_stock',
    title: 'Critical stock',
    description:
      'Products that are out of stock or at/below their reorder point, most urgent first, with on-hand quantity, ' +
      'reorder point and days of cover. Use for inventory, stock-out or reorder questions.',
    input: { limit: limit(50, 10) },
    ttlSeconds: 60,
    run: async (c, args) => buildCriticalStock(await c.inventory.lowStock(), args.limit),
  }),
  define({
    name: 'get_reconciliation_status',
    title: 'Bank reconciliation status',
    description:
      'Per bank account: unmatched bank lines and ledger entries (count and amount) and proposed matches waiting for ' +
      'human review. Use for bank reconciliation or unexplained bank movement questions.',
    input: {},
    ttlSeconds: 120,
    run: async (c) => buildReconciliation(await c.reconciliation.accounts()),
  }),
  define({
    name: 'get_fraud_risk',
    title: 'Fraud risk',
    description:
      'Recent real-time fraud decisions (approved / review / declined, declined amount) and the riskiest open cases ' +
      'in the analyst queue. Use for risky, suspicious or fraudulent transaction questions.',
    input: { window: limit(200, 200), limit: limit(20, 5) },
    ttlSeconds: 15,
    run: async (c, args) =>
      buildFraudRisk(
        await c.fraud.recentDecisions(args.window),
        await c.fraud.openCases(200),
        args.limit,
      ),
  }),
  define({
    name: 'get_procurement_pipeline',
    title: 'Procurement pipeline',
    description:
      'Purchase orders awaiting approval or open, open RFQs, agent-drafted POs and supplier invoices blocked by 3-way ' +
      'matching (with the reason). Use for purchasing, approvals, supplier invoice or commitment questions.',
    input: {},
    ttlSeconds: 60,
    run: async (c) =>
      buildProcurement(await c.procurement.overview(), await c.procurement.invoiceExceptions()),
  }),
];

export function findTool(name: string): ToolDefinition | undefined {
  return TOOL_CATALOG.find((t) => t.name === name);
}
