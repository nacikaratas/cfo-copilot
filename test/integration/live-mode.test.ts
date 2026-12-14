import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { sql } from 'kysely';
import request from 'supertest';
import { liveConnectors } from '../../src/infrastructure/connectors/factory';
import { snapshot } from '../support/memory';
import { Pg, startApp, startPg } from '../support/env';

/**
 * Five stand-in services on real sockets, answering with the recorded payloads, so the live code path (fetch,
 * timeouts, contract validation) runs end to end. The fraud service can be switched to "slow".
 */
let pg: Pg;
let services: Server;
let base: string;
let fraudDelayMs = 0;
let requests = 0;

beforeAll(async () => {
  const snap = snapshot();
  services = createServer((req, res) => {
    const [, service, ...rest] = (req.url ?? '/').split('/');
    const path = `/${rest.join('/')}`;
    requests += 1;
    const send = () => {
      if (path === '/health') return res.end(JSON.stringify({ status: 'ok' }));
      const recording = snap.services[service as keyof typeof snap.services] ?? {};
      if (!(path in recording)) {
        res.statusCode = 404;
        return res.end('{}');
      }
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(recording[path]));
    };
    if (service === 'fraud' && fraudDelayMs > 0) setTimeout(send, fraudDelayMs);
    else send();
  });
  await new Promise<void>((r) => services.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(services.address() as AddressInfo).port}`;
  pg = await startPg();
});
afterAll(async () => {
  services.closeAllConnections();
  await new Promise((r) => services.close(r));
  await pg.stop();
});

const urls = () => ({
  ledger: `${base}/ledger/`,
  stock: `${base}/stock/`,
  reconcile: `${base}/reconcile/`,
  fraud: `${base}/fraud/`,
  procure: `${base}/procure/`,
});

describe('live mode over real HTTP', () => {
  it('answers the brief from five services; a follow-up is served from the cache even while fraud is slow', async () => {
    const env = await startApp(pg, { connectors: liveConnectors(urls(), 300) });
    try {
      const http = request(env.app.getHttpServer());
      const ok = await http
        .post('/v1/chat')
        .send({ message: 'Give me the morning brief' })
        .expect(200);
      expect(ok.body.steps).toHaveLength(6);
      expect(
        ok.body.steps.every(
          (s: { ok: boolean; meta: { source: string } }) => s.ok && s.meta.source === 'live',
        ),
      ).toBe(true);
      expect(ok.body.grounding.grounded).toBe(true);
      const health = await http.get('/v1/connectors').expect(200);
      expect(health.body.services.every((s: { ok: boolean }) => s.ok)).toBe(true);

      fraudDelayMs = 1000; // slower than the 300 ms connector timeout
      const degraded = await http
        .post('/v1/chat')
        .send({ message: 'Riskli işlem var mı, stoklar ne durumda?' })
        .expect(200);
      expect(degraded.body.steps.map((s: { tool: string; ok: boolean }) => [s.tool, s.ok])).toEqual(
        [
          ['get_critical_stock', true], // cached from the brief
          ['get_fraud_risk', true], // fraud_risk has a 15 s TTL: still fresh from the brief
        ],
      );
    } finally {
      fraudDelayMs = 0;
      await env.close();
    }
  });

  it('with a cold cache the slow service times out and the answer says so', async () => {
    await sql`DELETE FROM tool_cache`.execute(pg.db);
    fraudDelayMs = 1000;
    const env = await startApp(pg, { connectors: liveConnectors(urls(), 300) });
    try {
      const res = await request(env.app.getHttpServer())
        .post('/v1/chat')
        .send({ message: 'Riskli işlem var mı, stoklar ne durumda?' })
        .expect(200);
      expect(res.body.steps.map((s: { tool: string; ok: boolean }) => [s.tool, s.ok])).toEqual([
        ['get_critical_stock', true],
        ['get_fraud_risk', false],
      ]);
      expect(res.body.steps[1].error).toMatch(
        /fraud: \/v1\/decisions\?limit=200 timed out after 300 ms/,
      );
      expect(res.body.answer).toContain('get_fraud_risk şu an erişilemiyor');
      expect(res.body.answer).toContain('Steel tube 25mm');
      expect(res.body.grounding.grounded).toBe(true);
      const failures = await request(env.app.getHttpServer()).get('/v1/audit/failures').expect(200);
      expect(failures.body[0]).toMatchObject({ tool: 'get_fraud_risk' });
    } finally {
      fraudDelayMs = 0;
      await env.close();
    }
  });

  it('a burst of 15 identical questions costs one upstream request per endpoint', async () => {
    await sql`DELETE FROM tool_cache`.execute(pg.db);
    const env = await startApp(pg, { connectors: liveConnectors(urls(), 2000) });
    try {
      const before = requests;
      const http = request(env.app.getHttpServer());
      const answers = await Promise.all(
        Array.from({ length: 15 }, () =>
          http.post('/v1/chat').send({ message: 'Which stock is critical?' }),
        ),
      );
      expect(answers.every((a) => a.status === 200)).toBe(true);
      expect(new Set(answers.map((a) => a.body.answer)).size).toBe(1);
      expect(requests - before).toBe(1); // GET /alerts/low-stock once
    } finally {
      await env.close();
    }
  });
});
