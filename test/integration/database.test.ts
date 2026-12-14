import { sql } from 'kysely';
import { ToolCallRecord } from '../../src/application/ports';
import { PgAuditLog } from '../../src/infrastructure/db/pg-audit';
import { PgConversations } from '../../src/infrastructure/db/pg-conversations';
import { PgToolCache } from '../../src/infrastructure/db/pg-tool-cache';
import { Pg, startPg } from '../support/env';

let pg: Pg;
beforeAll(async () => {
  pg = await startPg();
});
afterAll(async () => {
  await pg.stop();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const call = (over: Partial<ToolCallRecord> = {}): ToolCallRecord => ({
  conversationId: null,
  caller: 'api',
  tool: 'get_cash_position',
  args: {},
  status: 'ok',
  source: 'replay',
  cacheHit: false,
  latencyMs: 5,
  error: null,
  ...over,
});
const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return 'ok';
  } catch (e) {
    return (e as { code?: string }).code ?? String(e);
  }
};

describe('shared tool cache (PostgreSQL)', () => {
  it('single flight: 25 concurrent identical misses reach the service exactly once', async () => {
    const cache = new PgToolCache(pg.db, 'live');
    let loads = 0;
    const load = async () => {
      loads += 1;
      await sleep(150); // a slow upstream: every caller arrives while the first load is in flight
      return { total: '232850.50' };
    };
    const results = await Promise.all(
      Array.from({ length: 25 }, () => cache.getOrLoad('get_cash_position', {}, 60, load)),
    );
    expect(loads).toBe(1);
    expect(results.filter((r) => !r.hit)).toHaveLength(1);
    expect(results.every((r) => (r.value as { total: string }).total === '232850.50')).toBe(true);
    const { rows } = await sql<{
      hits: number;
    }>`SELECT hits FROM tool_cache WHERE namespace = 'live' AND tool = 'get_cash_position'`.execute(
      pg.db,
    );
    expect(rows[0]?.hits).toBe(24);
  });

  it('keys on canonical jsonb: argument order does not matter, values do, namespaces are separate', async () => {
    const cache = new PgToolCache(pg.db, 'live');
    let loads = 0;
    const load = async () => ({ n: ++loads });
    await cache.getOrLoad('get_fraud_risk', { window: 200, limit: 5 }, 60, load);
    expect((await cache.getOrLoad('get_fraud_risk', { limit: 5, window: 200 }, 60, load)).hit).toBe(
      true,
    );
    expect((await cache.getOrLoad('get_fraud_risk', { limit: 6, window: 200 }, 60, load)).hit).toBe(
      false,
    );
    expect(
      (
        await new PgToolCache(pg.db, 'replay').getOrLoad(
          'get_fraud_risk',
          { window: 200, limit: 5 },
          60,
          load,
        )
      ).hit,
    ).toBe(false);
    expect(loads).toBe(3);
  });

  it('expired rows reload in place; failures are never cached; purge removes expired rows', async () => {
    const cache = new PgToolCache(pg.db, 'live');
    let loads = 0;
    await cache.getOrLoad('get_critical_stock', { limit: 10 }, 1, async () => ++loads);
    await sleep(1100);
    const again = await cache.getOrLoad(
      'get_critical_stock',
      { limit: 10 },
      1,
      async () => ++loads,
    );
    expect(again).toEqual({ value: 2, hit: false });
    await expect(
      cache.getOrLoad('get_profit_and_loss', {}, 60, async () => {
        throw new Error('ledger down');
      }),
    ).rejects.toThrow('ledger down');
    const { rows } = await sql`SELECT 1 FROM tool_cache WHERE tool = 'get_profit_and_loss'`.execute(
      pg.db,
    );
    expect(rows).toHaveLength(0);
    await sleep(1100);
    expect(await cache.purgeExpired()).toBeGreaterThanOrEqual(1);
  });

  it('refuses a non-positive TTL at the database', async () => {
    expect(
      await code(
        sql`INSERT INTO tool_cache (namespace, tool, args, result, fetched_at, expires_at) VALUES ('live', 't', '{}', '{}', now(), now())`.execute(
          pg.db,
        ),
      ),
    ).toBe('23514');
  });
});

describe('tool call audit trail', () => {
  it('is append-only: UPDATE, DELETE and TRUNCATE are refused', async () => {
    const audit = new PgAuditLog(pg.db);
    await audit.record(call());
    expect(await code(sql`UPDATE tool_calls SET latency_ms = 0`.execute(pg.db))).toBe('42501');
    expect(await code(sql`DELETE FROM tool_calls`.execute(pg.db))).toBe('42501');
    expect(await code(sql`TRUNCATE tool_calls`.execute(pg.db))).toBe('42501');
  });

  it('CHECK constraints encode the audit rules', async () => {
    const audit = new PgAuditLog(pg.db);
    expect(await code(audit.record(call({ status: 'error', error: null })))).toBe('23514'); // a failure must say why
    expect(await code(audit.record(call({ status: 'ok', error: 'x' })))).toBe('23514');
    expect(await code(audit.record(call({ status: 'error', error: 'x', cacheHit: true })))).toBe(
      '23514',
    ); // failures are never cache hits
    expect(await code(audit.record(call({ caller: 'hacker' as 'api' })))).toBe('23514');
    expect(await code(audit.record(call({ tool: 'DROP TABLE' })))).toBe('23514');
    expect(await code(audit.record(call({ latencyMs: -1 })))).toBe('23514');
    expect(
      await code(audit.record(call({ conversationId: '00000000-0000-0000-0000-000000000000' }))),
    ).toBe('23503');
  });

  it('SLO query matches a computation in JS (calls, errors, cache hits, p50, p95)', async () => {
    const audit = new PgAuditLog(pg.db);
    const latencies = Array.from({ length: 40 }, (_, i) => (i * 37) % 101);
    for (const [i, latencyMs] of latencies.entries()) {
      const failed = i % 10 === 0;
      await audit.record(
        call({
          tool: 'get_fraud_risk',
          latencyMs,
          status: failed ? 'error' : 'ok',
          error: failed ? 'timeout' : null,
          cacheHit: !failed && i % 4 === 1,
        }),
      );
    }
    const row = (await audit.slo(1)).find((r) => r.tool === 'get_fraud_risk')!;
    const sorted = [...latencies].sort((a, b) => a - b);
    const pct = (p: number) => {
      const pos = p * (sorted.length - 1);
      const lo = Math.floor(pos);
      return sorted[lo]! + (sorted[Math.ceil(pos)]! - sorted[lo]!) * (pos - lo);
    };
    expect(row).toMatchObject({ calls: 40, errors: 4, errorRatePct: 10 });
    expect(row.cacheHitPct).toBe(
      Math.round((1000 * latencies.filter((_, i) => i % 10 !== 0 && i % 4 === 1).length) / 40) / 10,
    );
    expect(row.p50Ms).toBeCloseTo(pct(0.5), 6);
    expect(row.p95Ms).toBeCloseTo(pct(0.95), 6);
    expect((await audit.recentFailures(2)).every((f) => f.error === 'timeout')).toBe(true);
  });

  it('the SLO query is an index-only scan on the covering index once the table is large', async () => {
    await sql`ALTER TABLE tool_calls DISABLE TRIGGER tool_calls_append_only`.execute(pg.db); // bulk-load only; restored below
    await sql`
      INSERT INTO tool_calls (caller, tool, args, status, source, cache_hit, latency_ms, error, created_at)
      SELECT 'copilot', (ARRAY['get_cash_position','get_fraud_risk','get_critical_stock'])[1 + g % 3], '{}',
             CASE WHEN g % 50 = 0 THEN 'error' ELSE 'ok' END, 'live', g % 3 = 0 AND g % 50 <> 0, g % 400,
             CASE WHEN g % 50 = 0 THEN 'timeout' END, now() - make_interval(mins => g % (60 * 24 * 30))
        FROM generate_series(1, 200000) g`.execute(pg.db);
    await sql`ALTER TABLE tool_calls ENABLE TRIGGER tool_calls_append_only`.execute(pg.db);
    await sql`VACUUM ANALYZE tool_calls`.execute(pg.db);
    const { rows } = await sql<{ 'QUERY PLAN': string }>`
      EXPLAIN SELECT tool, count(*), percentile_cont(0.95) WITHIN GROUP (ORDER BY latency_ms)
        FROM tool_calls WHERE created_at > now() - interval '24 hours' GROUP BY tool`.execute(
      pg.db,
    );
    const plan = rows.map((r) => r['QUERY PLAN']).join('\n');
    expect(plan).toMatch(/Index Only Scan using tool_calls_slo_idx/);
    const failures = await sql<{
      'QUERY PLAN': string;
    }>`EXPLAIN SELECT * FROM tool_calls WHERE status = 'error' ORDER BY created_at DESC LIMIT 20`.execute(
      pg.db,
    );
    expect(failures.rows.map((r) => r['QUERY PLAN']).join('\n')).toMatch(/tool_calls_failures_idx/);
    // the append-only trigger is back
    expect(await code(sql`DELETE FROM tool_calls WHERE id = 1`.execute(pg.db))).toBe('42501');
  });
});

describe('conversations', () => {
  it('questions carry no verdict, answers must; a new message touches the conversation', async () => {
    const repo = new PgConversations(pg.db);
    const id = await repo.create('cash?');
    const before = (await repo.list(50)).find((c) => c.id === id)!.updatedAt;
    await sleep(1100);
    await repo.append(id, { role: 'user', content: 'cash?', grounded: null, trace: null });
    await repo.append(id, {
      role: 'assistant',
      content: 'ok',
      grounded: true,
      trace: { steps: [] },
    });
    expect((await repo.history(id)).map((m) => [m.role, m.grounded])).toEqual([
      ['user', null],
      ['assistant', true],
    ]);
    const after = (await repo.list(50)).find((c) => c.id === id)!;
    expect(after.messages).toBe(2);
    expect(after.updatedAt > before).toBe(true);
    expect(
      await code(
        repo.append(id, { role: 'assistant', content: 'no verdict', grounded: null, trace: null }),
      ),
    ).toBe('23514');
    expect(
      await code(repo.append(id, { role: 'user', content: 'q', grounded: true, trace: null })),
    ).toBe('23514');
    expect(
      await code(repo.append(id, { role: 'user', content: 'q', grounded: null, trace: { x: 1 } })),
    ).toBe('23514');
    expect(await repo.exists('not-a-uuid')).toBe(false);
  });
});
