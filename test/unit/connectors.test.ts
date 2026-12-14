import { z } from 'zod';
import { UpstreamError } from '../../src/domain/errors';
import { liveConnectors } from '../../src/infrastructure/connectors/factory';
import {
  FetchHttp,
  joinUrl,
  RecordingHttp,
  ReplayHttp,
} from '../../src/infrastructure/connectors/http';
import { snapshot } from '../support/memory';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const URLS = {
  ledger: 'http://ledger',
  stock: 'http://stock',
  reconcile: 'http://recon',
  fraud: 'http://fraud',
  procure: 'http://procure',
};

/** A fake network: each service answers from the recorded snapshot. */
function recordedNetwork(): typeof fetch {
  const snap = snapshot();
  const byHost: Record<string, keyof typeof snap.services> = {
    ledger: 'ledger',
    stock: 'stock',
    recon: 'reconcile',
    fraud: 'fraud',
    procure: 'procure',
  };
  return (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    const recording = snap.services[byHost[url.hostname]!];
    const key = `${url.pathname}${url.search}`;
    if (url.pathname === '/health') return json({ status: 'ok' });
    return key in recording ? json(recording[key]) : json({ message: 'not found' }, 404);
  }) as typeof fetch;
}

describe('service connectors', () => {
  it('map every recorded service payload into domain snapshots', async () => {
    const c = liveConnectors(URLS, 1000, recordedNetwork());
    const tb = await c.ledger.trialBalance();
    expect(tb.baseCurrency).toBe('TRY');
    expect(tb.lines.find((l) => l.code === '1020')?.balance.toFixed2()).toBe('1500.00');
    expect((await c.inventory.lowStock()).map((s) => s.sku).sort()).toEqual([
      'RIM-26',
      'TUBE-ST',
      'TYRE-26',
    ]);
    const [recon] = await c.reconciliation.accounts();
    expect(recon).toMatchObject({
      accountId: 1,
      bankUnmatched: 16,
      ledgerUnmatched: 14,
      pendingReview: 29,
    });
    expect(recon?.ledgerUnmatchedAmount.toFixed2()).toBe('-62500.92');
    expect(await c.fraud.recentDecisions(10)).toHaveLength(10);
    expect((await c.fraud.openCases(500)).length).toBeGreaterThan(0);
    expect((await c.procurement.overview()).poByStatus).toMatchObject({ pending_approval: 1 });
    const [invoice] = await c.procurement.invoiceExceptions();
    expect(invoice).toMatchObject({
      invoiceNumber: 'NRD-2026-1207',
      supplier: 'Nordic Parts',
      currency: 'EUR',
    });
    expect(invoice?.total.toFixed2()).toBe('12600.00');
    expect(invoice?.reasons[0]).toMatch(/12\.00% above the PO/);
    expect(await c.health('ledger')).toMatchObject({ ok: true });
  });

  it('turn timeouts, HTTP errors and contract breaks into UpstreamError naming the service', async () => {
    const slow = (async (_: unknown, init?: RequestInit) =>
      new Promise((_resolve, reject) =>
        init?.signal?.addEventListener('abort', () =>
          reject(Object.assign(new Error('t'), { name: 'TimeoutError' })),
        ),
      )) as typeof fetch;
    await expect(
      new FetchHttp('fraud', 'http://fraud', 50, slow).get('/v1/cases', z.unknown()),
    ).rejects.toThrow('fraud: /v1/cases timed out after 50 ms');
    const down = (async () => {
      throw new TypeError('fetch failed');
    }) as typeof fetch;
    await expect(
      new FetchHttp('stock', 'http://stock', 50, down).get('/x', z.unknown()),
    ).rejects.toThrow('stock: /x unreachable');
    const fivehundred = (async () => json({}, 503)) as typeof fetch;
    await expect(
      new FetchHttp('ledger', 'http://l', 50, fivehundred).get('/x', z.unknown()),
    ).rejects.toThrow('returned HTTP 503');
    const changed = (async () => json([{ sku: 1 }])) as typeof fetch;
    const c = liveConnectors(URLS, 50, changed);
    await expect(c.inventory.lowStock()).rejects.toBeInstanceOf(UpstreamError);
    await expect(c.inventory.lowStock()).rejects.toThrow(
      /stock: unexpected response from \/alerts\/low-stock/,
    );
    expect(await liveConnectors(URLS, 50, down).health('fraud')).toMatchObject({ ok: false });
  });

  it('replay serves only what was recorded; recording keeps raw bodies', async () => {
    const replayHttp = new ReplayHttp('stock', { '/a': [1] });
    expect(await replayHttp.get('/a', z.array(z.number()))).toEqual([1]);
    await expect(replayHttp.get('/b', z.unknown())).rejects.toThrow(
      'stock: no recorded response for /b',
    );
    const recorder = new RecordingHttp(
      new FetchHttp('stock', 'http://stock', 100, (async () => json({ v: 1 })) as typeof fetch),
    );
    await recorder.get('/x?y=1', z.object({ v: z.number() }));
    expect(recorder.recording).toEqual({ '/x?y=1': { v: 1 } });
    expect(recorder.service).toBe('stock');
  });

  it('keeps a base path prefix (services behind a reverse proxy)', () => {
    expect(joinUrl('http://gw/stock/', '/alerts/low-stock')).toBe(
      'http://gw/stock/alerts/low-stock',
    );
    expect(joinUrl('http://stock:3000', '/alerts/low-stock')).toBe(
      'http://stock:3000/alerts/low-stock',
    );
    expect(joinUrl('http://gw/fraud', 'v1/cases?status=open')).toBe(
      'http://gw/fraud/v1/cases?status=open',
    );
  });
});
