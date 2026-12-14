import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { PostgreSqlContainer, StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Kysely } from 'kysely';
import { Connectors } from '../../src/application/ports';
import { loadConfig } from '../../src/config';
import { createApp } from '../../src/create-app';
import { LlmProvider } from '../../src/domain/agent';
import { createDatabase, Database } from '../../src/infrastructure/db/database';
import { migrateUp } from '../../src/infrastructure/db/migrate';
import { createRuntime, Runtime } from '../../src/runtime';

export interface Pg {
  container: StartedPostgreSqlContainer;
  url: string;
  db: Kysely<Database>;
  stop(): Promise<void>;
}

/** Real PostgreSQL 16 in Docker, migrated with the project's own SQL migrations. */
export async function startPg(poolSize = 30): Promise<Pg> {
  const container = await new PostgreSqlContainer('postgres:16-alpine').start();
  const url = container.getConnectionUri();
  await migrateUp(url);
  const db = createDatabase(url, poolSize);
  return {
    container,
    url,
    db,
    async stop() {
      await db.destroy();
      await container.stop();
    },
  };
}

export async function startApp(
  pg: Pg,
  options: { connectors?: Connectors; llm?: LlmProvider; env?: Record<string, string> } = {},
) {
  const config = loadConfig({ DATABASE_URL: pg.url, ...options.env });
  const runtime: Runtime = await createRuntime({
    config,
    db: pg.db,
    connectors: options.connectors,
    llm: options.llm,
  });
  const app: INestApplication = await createApp(runtime, { logger: false });
  await app.init();
  return {
    app,
    runtime,
    async close() {
      await app.close();
      await runtime.close();
    },
  };
}
