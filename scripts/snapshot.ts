/**
 * Records the running ecosystem's responses into fixtures/ledgerline-snapshot.json, the data replay mode serves.
 * Every tool runs once against the live services through RecordingHttp, so the snapshot holds exactly the requests
 * the tools make (and the adapters' contract validation runs on real payloads while recording).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { TOOL_CATALOG } from '../src/application/tool-catalog';
import { loadConfig } from '../src/config';
import { perService } from '../src/domain/snapshots';
import { connectorsFrom, liveHttp, Snapshot } from '../src/infrastructure/connectors/factory';
import { RecordingHttp } from '../src/infrastructure/connectors/http';

async function main(): Promise<void> {
  const config = loadConfig({ DATABASE_URL: 'postgres://unused/unused', ...process.env });
  const live = liveHttp(
    {
      ledger: config.LEDGER_URL,
      stock: config.STOCK_URL,
      reconcile: config.RECONCILE_URL,
      fraud: config.FRAUD_URL,
      procure: config.PROCURE_URL,
    },
    config.CONNECTOR_TIMEOUT_MS,
  );
  const recorders = perService((s) => new RecordingHttp(live[s]));
  const connectors = connectorsFrom('live', recorders, async () => ({ ok: true, latencyMs: 0 }));
  for (const tool of TOOL_CATALOG) {
    const defaults = Object.fromEntries(
      Object.entries(tool.input).map(([k, schema]) => [k, schema.parse(undefined)]),
    );
    const result = await tool.run(connectors, defaults);
    console.log(`${tool.name}: ${JSON.stringify(result).length} bytes`);
  }
  const snapshot: Snapshot = {
    capturedAt: new Date().toISOString(),
    services: perService((s) => recorders[s].recording),
  };
  const out = path.resolve(__dirname, '..', config.SNAPSHOT_PATH);
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(snapshot, null, 2)}\n`);
  console.log(`wrote ${out}`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
