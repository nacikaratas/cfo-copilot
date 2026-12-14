/**
 * Writes docs/explain.txt: EXPLAIN (ANALYZE, BUFFERS) for the audit queries on 500k tool calls, with and without
 * their indexes, plus the cache single-flight measurement. Run against a THROWAWAY database (it bulk-loads rows):
 *   DATABASE_URL=postgres://postgres:postgres@localhost:5440/copilot npx tsx scripts/explain-report.ts
 */
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { sql } from 'kysely';
import { loadConfig } from '../src/config';
import { createDatabase } from '../src/infrastructure/db/database';
import { migrateUp } from '../src/infrastructure/db/migrate';
import { PgToolCache } from '../src/infrastructure/db/pg-tool-cache';

const ROWS = 500_000;

async function main(): Promise<void> {
  const config = loadConfig();
  await migrateUp(config.DATABASE_URL);
  const db = createDatabase(config.DATABASE_URL, 40);
  const out: string[] = [
    `# cfo-copilot EXPLAIN report (${new Date().toISOString()}, PostgreSQL ${(await sql<{ v: string }>`SHOW server_version`.execute(db)).rows[0]?.v})`,
    '',
  ];
  const explain = async (title: string, query: string, settings = '') => {
    const result = await db.transaction().execute(async (tx) => {
      if (settings) await sql.raw(settings).execute(tx);
      return sql.raw<{ 'QUERY PLAN': string }>(`EXPLAIN (ANALYZE, BUFFERS) ${query}`).execute(tx);
    });
    out.push(
      `## ${title}`,
      '',
      '```',
      query.trim(),
      settings ? `-- with: ${settings}` : '',
      '',
      ...result.rows.map((r) => r['QUERY PLAN']),
      '```',
      '',
    );
  };

  const { rows } = await sql<{ n: number }>`SELECT count(*)::int AS n FROM tool_calls`.execute(db);
  if ((rows[0]?.n ?? 0) < ROWS) {
    await sql`ALTER TABLE tool_calls DISABLE TRIGGER tool_calls_append_only`.execute(db);
    await sql`
      INSERT INTO tool_calls (caller, tool, args, status, source, cache_hit, latency_ms, error, created_at)
      SELECT (ARRAY['copilot','mcp-http','mcp-stdio','api'])[1 + g % 4],
             (ARRAY['get_cash_position','get_profit_and_loss','get_critical_stock','get_reconciliation_status','get_fraud_risk','get_procurement_pipeline'])[1 + g % 6],
             '{}', CASE WHEN g % 200 = 0 THEN 'error' ELSE 'ok' END, 'live', g % 3 = 0 AND g % 200 <> 0,
             ((g::bigint * 7919) % 500)::int, CASE WHEN g % 200 = 0 THEN 'timed out' END,
             now() - make_interval(secs => g * 5)   -- 500k calls over ~29 days
        FROM generate_series(1, ${ROWS}) g`.execute(db);
    await sql`ALTER TABLE tool_calls ENABLE TRIGGER tool_calls_append_only`.execute(db);
  }
  await sql`VACUUM ANALYZE tool_calls`.execute(db);
  out.push(`tool_calls rows: ${ROWS}`, '');

  const slo = `SELECT tool, count(*), count(*) FILTER (WHERE status = 'error') AS errors,
       percentile_cont(0.5) WITHIN GROUP (ORDER BY latency_ms) AS p50,
       percentile_cont(0.95) WITHIN GROUP (ORDER BY latency_ms) AS p95
  FROM tool_calls WHERE created_at > now() - interval '24 hours' GROUP BY tool ORDER BY tool`;
  await explain('SLO query (24 h window): index-only scan on the covering index', slo);
  await explain(
    'SLO query without the covering index (index scans disabled)',
    slo,
    'SET LOCAL enable_indexscan = off; SET LOCAL enable_indexonlyscan = off; SET LOCAL enable_bitmapscan = off;',
  );
  const failures = `SELECT tool, error, created_at FROM tool_calls WHERE status = 'error' ORDER BY created_at DESC LIMIT 20`;
  await explain('Recent failures: partial index (only failed rows)', failures);
  await explain(
    'Recent failures without the partial index',
    failures,
    'SET LOCAL enable_indexscan = off; SET LOCAL enable_indexonlyscan = off; SET LOCAL enable_bitmapscan = off;',
  );
  const sizes = await sql<{ name: string; size: string }>`
    SELECT c.relname AS name, pg_size_pretty(pg_relation_size(c.oid)) AS size
      FROM pg_class c WHERE c.relname IN ('tool_calls', 'tool_calls_slo_idx', 'tool_calls_failures_idx', 'tool_calls_pkey') ORDER BY 1`.execute(
    db,
  );
  out.push(
    '## Relation sizes',
    '',
    '```',
    ...sizes.rows.map((r) => `${r.name.padEnd(26)} ${r.size}`),
    '```',
    '',
  );

  // single flight: 50 concurrent identical misses against a 200 ms "service"
  const cache = new PgToolCache(db, 'live');
  await sql`DELETE FROM tool_cache WHERE tool = 'explain_probe'`.execute(db);
  let loads = 0;
  const started = performance.now();
  await Promise.all(
    Array.from({ length: 50 }, () =>
      cache.getOrLoad('explain_probe', { n: 1 }, 60, async () => {
        loads += 1;
        await new Promise((r) => setTimeout(r, 200));
        return { ok: true };
      }),
    ),
  );
  out.push(
    '## Cache single flight',
    '',
    `50 concurrent identical calls, upstream takes 200 ms: upstream calls = ${loads}, wall time = ${Math.round(performance.now() - started)} ms`,
    '',
  );

  const file = path.resolve(__dirname, '../docs/explain.txt');
  writeFileSync(file, out.join('\n'));
  console.log(`wrote ${file}`);
  await db.destroy();
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
