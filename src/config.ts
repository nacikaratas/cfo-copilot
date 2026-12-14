import { z } from 'zod';

const url = z.string().url();
const schema = z.object({
  DATABASE_URL: url,
  PORT: z.coerce.number().int().min(1).max(65535).default(3020),
  DB_POOL_SIZE: z.coerce.number().int().min(1).max(100).default(20),
  CORS_ORIGINS: z.string().default('http://localhost:3021'),
  /** `replay` = recorded responses from fixtures/ (runs anywhere); `live` = call the five Ledgerline services. */
  CONNECTOR_MODE: z.enum(['live', 'replay']).default('replay'),
  SNAPSHOT_PATH: z.string().default('fixtures/ledgerline-snapshot.json'),
  CONNECTOR_TIMEOUT_MS: z.coerce.number().int().min(100).max(60000).default(3000),
  LEDGER_URL: url.default('http://localhost:4101'),
  STOCK_URL: url.default('http://localhost:4102'),
  RECONCILE_URL: url.default('http://localhost:4103'),
  FRAUD_URL: url.default('http://localhost:4104'),
  PROCURE_URL: url.default('http://localhost:4105'),
  /** `fake` = deterministic offline planner (no key); `openai` = any OpenAI-compatible endpoint with tool calling;
   * `hallucinating-demo` = simulates a model that invents a figure, to demonstrate the grounding guard. */
  LLM_PROVIDER: z.enum(['fake', 'openai', 'hallucinating-demo']).default('fake'),
  LLM_BASE_URL: url.default('https://generativelanguage.googleapis.com/v1beta/openai'),
  LLM_API_KEY: z.string().default(''),
  LLM_MODEL: z.string().default('gemini-2.0-flash'),
  LLM_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(30000),
});

export type AppConfig = z.infer<typeof schema>;

/** Validates the environment once at start-up so the app fails fast on bad configuration. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid configuration: ${problems}`);
  }
  if (parsed.data.LLM_PROVIDER === 'openai' && parsed.data.LLM_API_KEY === '') {
    throw new Error('Invalid configuration: LLM_PROVIDER=openai needs LLM_API_KEY');
  }
  return parsed.data;
}
