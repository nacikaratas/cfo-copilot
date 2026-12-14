import { Kysely, PostgresDialect } from 'kysely';
import { Pool, types } from 'pg';

/** Queries are written as SQL; Kysely provides the pool, transactions and parameter binding. */
export type Database = Record<string, never>;

// BIGINT (ids, counts) -> number: far beyond any realistic count; NUMERIC stays a string.
types.setTypeParser(20, (value) => Number(value));
types.setTypeParser(1700, (value) => value);

export function createDatabase(databaseUrl: string, poolSize = 20): Kysely<Database> {
  return new Kysely<Database>({
    dialect: new PostgresDialect({
      pool: new Pool({ connectionString: databaseUrl, max: poolSize }),
    }),
  });
}
