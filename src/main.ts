import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { loadConfig } from './config';
import { createApp } from './create-app';
import { createDatabase } from './infrastructure/db/database';
import { createRuntime } from './runtime';

const PURGE_EVERY_MS = 10 * 60 * 1000;

async function bootstrap(): Promise<void> {
  const config = loadConfig();
  const db = createDatabase(config.DATABASE_URL, config.DB_POOL_SIZE);
  const runtime = await createRuntime({ config, db });
  const app = await createApp(runtime);
  app.enableShutdownHooks();
  const purge = setInterval(
    () => void runtime.cache.purgeExpired().catch(() => undefined),
    PURGE_EVERY_MS,
  );
  purge.unref();
  await app.listen(config.PORT);
  new Logger('cfo-copilot').log(
    `connectors: ${runtime.connectors.mode}, llm: ${runtime.llm.name}, port ${config.PORT}`,
  );
}

bootstrap().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
