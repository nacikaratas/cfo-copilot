/**
 * Puts the seeded ecosystem into an "end of month" state worth asking a CFO copilot about, using only the services'
 * public APIs: three products pushed under their reorder point, one PO waiting for approval and one supplier
 * invoice that fails 3-way matching on price. Run after scripts/seed-ecosystem.sh.
 */
const STOCK = process.env.STOCK_URL ?? 'http://localhost:4102';
const PROCURE = process.env.PROCURE_URL ?? 'http://localhost:4105';

type Json = Record<string, unknown>;

async function call<T>(method: string, url: string, body?: unknown, user?: string): Promise<T> {
  const response = await fetch(url, {
    method,
    headers: { 'content-type': 'application/json', ...(user ? { 'x-user-id': user } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok)
    throw new Error(`${method} ${url} -> ${response.status} ${await response.text()}`);
  return (await response.json()) as T;
}

async function stockScenario(): Promise<void> {
  const targets: Record<string, number> = { 'RIM-26': 70, 'TUBE-ST': 0, 'TYRE-26': 95 };
  const levels = await call<{ productId: string; sku: string; warehouseId: string; qty: number }[]>(
    'GET',
    `${STOCK}/stock`,
  );
  for (const [sku, target] of Object.entries(targets)) {
    const rows = levels.filter((l) => l.sku === sku && l.qty > 0);
    let excess = rows.reduce((s, r) => s + r.qty, 0) - target;
    for (const row of rows) {
      if (excess <= 0) break;
      const qty = Math.min(row.qty, excess);
      await call('POST', `${STOCK}/movements/issue`, {
        productId: row.productId,
        warehouseId: row.warehouseId,
        qty,
        reference: 'month-end production run',
      });
      excess -= qty;
    }
    console.log(`stock: ${sku} -> ${target} on hand`);
  }
}

async function procurementScenario(): Promise<void> {
  const users = await call<{ id: string; name: string }[]>('GET', `${PROCURE}/v1/users`);
  const suppliers = await call<{ id: string; name: string }[]>('GET', `${PROCURE}/v1/suppliers`);
  const user = (first: string) => users.find((u) => u.name.startsWith(first))?.id as string;
  const supplier = (first: string) => suppliers.find((s) => s.name.startsWith(first))?.id as string;

  async function draftPo(
    description: string,
    qty: number,
    prices: Record<string, number>,
    winner: string,
  ) {
    const req = await call<{ id: string; lines: { id: string }[] }>(
      'POST',
      `${PROCURE}/v1/requisitions`,
      {
        department: 'Operations',
        justification: `${description} for Q1`,
        lines: [{ description, quantity: qty, estUnitPriceMinor: prices[winner] }],
      },
      user('Ayşe'),
    );
    const rfq = await call<{ id: string }>(
      'POST',
      `${PROCURE}/v1/requisitions/${req.id}/rfq`,
      { supplierIds: Object.keys(prices).map(supplier), dueDate: '2099-01-31' },
      user('Mert'),
    );
    for (const [name, price] of Object.entries(prices)) {
      await call(
        'POST',
        `${PROCURE}/v1/rfqs/${rfq.id}/quotes`,
        {
          supplierId: supplier(name),
          leadTimeDays: 7,
          paymentTermsDays: 30,
          validUntil: '2099-12-31',
          prices: [{ requisitionLineId: req.lines[0]?.id, unitPriceMinor: price }],
        },
        user('Mert'),
      );
    }
    const po = await call<{ id: string }>(
      'POST',
      `${PROCURE}/v1/purchase-orders`,
      { rfqId: rfq.id, supplierId: supplier(winner), rationale: 'Best total cost' },
      user('Mert'),
    );
    await call('POST', `${PROCURE}/v1/purchase-orders/${po.id}/submit`, {}, user('Mert'));
    return po.id;
  }

  // 1) A large order waiting in the approval chain.
  const pending = await draftPo(
    'Forklift battery pack',
    4,
    { Alpine: 4_150_000, Bosphorus: 3_980_000 },
    'Bosphorus',
  );
  console.log(`procure: PO ${pending} waits for approval`);

  // 2) An issued, fully received order whose invoice comes in 12% over the PO price -> 3-way match exception.
  const poId = await draftPo(
    'Steel tube 25mm (bulk)',
    500,
    { Alpine: 2_400, Nordic: 2_250 },
    'Nordic',
  );
  const detail = await call<{ requiredLevels: number }>(
    'GET',
    `${PROCURE}/v1/purchase-orders/${poId}`,
  );
  const approvers = ['Selin', 'Burak', 'Deniz', 'Kaan'];
  for (let level = 0; level < detail.requiredLevels; level++) {
    await call(
      'POST',
      `${PROCURE}/v1/purchase-orders/${poId}/approve`,
      { comment: 'ok' },
      user(approvers[level] as string),
    );
  }
  await call('POST', `${PROCURE}/v1/purchase-orders/${poId}/issue`, {}, user('Mert'));
  const issued = await call<{ lines: { id: string; quantity: number; unitPriceMinor: number }[] }>(
    'GET',
    `${PROCURE}/v1/purchase-orders/${poId}`,
  );
  const line = issued.lines[0] as { id: string; quantity: number; unitPriceMinor: number };
  await call(
    'POST',
    `${PROCURE}/v1/purchase-orders/${poId}/receipts`,
    { lines: [{ poLineId: line.id, quantity: line.quantity }] },
    user('Emre'),
  );
  const invoice = await call<Json>(
    'POST',
    `${PROCURE}/v1/invoices`,
    {
      poId,
      invoiceNumber: 'NRD-2026-1207',
      invoiceDate: '2026-12-12',
      lines: [
        {
          poLineId: line.id,
          quantity: line.quantity,
          unitPriceMinor: Math.round(line.unitPriceMinor * 1.12),
        },
      ],
    },
    user('Okan'),
  );
  console.log(`procure: invoice NRD-2026-1207 -> ${String(invoice.status)}`);
}

async function main(): Promise<void> {
  await stockScenario();
  await procurementScenario();
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
