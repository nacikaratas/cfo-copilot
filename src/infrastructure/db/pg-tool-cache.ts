import { Kysely, sql } from 'kysely';
import { ConnectorMode, ToolCache } from '../../application/ports';
import { Database } from './database';

/**
 * Read-through cache in PostgreSQL, shared by every API replica.
 *
 * Hit: one UPDATE ... RETURNING (counts the hit and reads the row in a single round trip).
 * Miss: a transaction takes pg_advisory_xact_lock on the cache key, re-checks, and only then calls the service.
 * Concurrent identical misses queue on the lock and find the fresh row, so a burst of N identical questions reaches
 * the upstream service once (single flight across processes). Failures are never cached.
 */
export class PgToolCache implements ToolCache {
  constructor(
    private readonly db: Kysely<Database>,
    private readonly namespace: ConnectorMode,
  ) {}

  async getOrLoad<T>(
    tool: string,
    args: Record<string, unknown>,
    ttlSeconds: number,
    load: () => Promise<T>,
  ): Promise<{ value: T; hit: boolean }> {
    const fresh = await this.readFresh(this.db, tool, args);
    if (fresh !== undefined) return { value: fresh as T, hit: true };

    return this.db.transaction().execute(async (tx) => {
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${this.namespace} || ':' || ${tool} || ':' || md5(${JSON.stringify(args)}::jsonb::text), 0))`.execute(
        tx,
      );
      const raced = await this.readFresh(tx, tool, args);
      if (raced !== undefined) return { value: raced as T, hit: true };
      const value = await load();
      await sql`
        INSERT INTO tool_cache (namespace, tool, args, result, fetched_at, expires_at)
        VALUES (${this.namespace}, ${tool}, ${JSON.stringify(args)}::jsonb, ${JSON.stringify(value)}::jsonb,
                clock_timestamp(), clock_timestamp() + make_interval(secs => ${ttlSeconds}))
        ON CONFLICT (namespace, tool, args_hash) DO UPDATE
          SET result = EXCLUDED.result, fetched_at = EXCLUDED.fetched_at, expires_at = EXCLUDED.expires_at, hits = 0`.execute(
        tx,
      );
      return { value, hit: false };
    });
  }

  private async readFresh(
    db: Kysely<Database>,
    tool: string,
    args: Record<string, unknown>,
  ): Promise<unknown> {
    const { rows } = await sql<{ result: unknown }>`
      UPDATE tool_cache SET hits = hits + 1
       WHERE namespace = ${this.namespace} AND tool = ${tool}
         AND args_hash = md5(${JSON.stringify(args)}::jsonb::text) AND expires_at > clock_timestamp()
      RETURNING result`.execute(db);
    return rows[0]?.result;
  }

  /** Drops expired rows; the API runs it on a timer. */
  async purgeExpired(): Promise<number> {
    const result = await sql`DELETE FROM tool_cache WHERE expires_at <= clock_timestamp()`.execute(
      this.db,
    );
    return Number(result.numAffectedRows ?? 0);
  }
}

/** For tests and the stdio server without a database. */
export const noCache: ToolCache = {
  async getOrLoad(_tool, _args, _ttl, load) {
    return { value: await load(), hit: false };
  },
};
