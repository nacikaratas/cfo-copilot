import { Kysely, sql } from 'kysely';
import { AuditLog, AuditQueries, ToolCallRecord, ToolSlo } from '../../application/ports';
import { Database } from './database';

export class PgAuditLog implements AuditLog, AuditQueries {
  constructor(private readonly db: Kysely<Database>) {}

  async record(call: ToolCallRecord): Promise<void> {
    await sql`
      INSERT INTO tool_calls (conversation_id, caller, tool, args, status, source, cache_hit, latency_ms, error)
      VALUES (${call.conversationId}, ${call.caller}, ${call.tool}, ${JSON.stringify(call.args)}::jsonb, ${call.status},
              ${call.source}, ${call.cacheHit}, ${call.latencyMs}, ${call.error})`.execute(this.db);
  }

  /** Per-tool service levels over a window, served by an index-only scan on tool_calls_slo_idx. */
  async slo(sinceHours: number): Promise<ToolSlo[]> {
    const { rows } = await sql<ToolSlo>`
      SELECT tool,
             count(*)::int AS calls,
             (count(*) FILTER (WHERE status = 'error'))::int AS errors,
             round(100.0 * count(*) FILTER (WHERE status = 'error') / count(*), 1)::float8 AS "errorRatePct",
             round(100.0 * count(*) FILTER (WHERE cache_hit) / count(*), 1)::float8 AS "cacheHitPct",
             percentile_cont(0.5) WITHIN GROUP (ORDER BY latency_ms)::float8 AS "p50Ms",
             percentile_cont(0.95) WITHIN GROUP (ORDER BY latency_ms)::float8 AS "p95Ms",
             to_char(max(created_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "lastCallAt"
        FROM tool_calls
       WHERE created_at > now() - make_interval(hours => ${sinceHours})
       GROUP BY tool
       ORDER BY tool`.execute(this.db);
    return rows;
  }

  async recentFailures(
    limit: number,
  ): Promise<{ tool: string; error: string; createdAt: string }[]> {
    const { rows } = await sql<{ tool: string; error: string; createdAt: string }>`
      SELECT tool, error, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "createdAt"
        FROM tool_calls WHERE status = 'error' ORDER BY created_at DESC LIMIT ${limit}`.execute(
      this.db,
    );
    return rows;
  }
}
