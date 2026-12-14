import { readFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { ConnectorMode, Connectors } from '../../application/ports';
import { perService, ServiceName } from '../../domain/snapshots';
import { FetchHttp, HttpJson, Recording, ReplayHttp } from './http';
import {
  FraudConnector,
  InventoryConnector,
  LedgerConnector,
  ProcurementConnector,
  ReconciliationConnector,
} from './ledgerline';

export interface Snapshot {
  capturedAt: string;
  services: Record<ServiceName, Recording>;
}

export function loadSnapshot(file: string): Snapshot {
  const resolved = path.isAbsolute(file) ? file : path.resolve(__dirname, '../../..', file);
  return JSON.parse(readFileSync(resolved, 'utf8')) as Snapshot;
}

export function connectorsFrom(
  mode: ConnectorMode,
  http: Record<ServiceName, HttpJson>,
  health: Connectors['health'],
): Connectors {
  return {
    mode,
    ledger: new LedgerConnector(http.ledger),
    inventory: new InventoryConnector(http.stock),
    reconciliation: new ReconciliationConnector(http.reconcile),
    fraud: new FraudConnector(http.fraud),
    procurement: new ProcurementConnector(http.procure),
    health,
  };
}

export function replayConnectors(snapshot: Snapshot): Connectors {
  const http = perService((s) => new ReplayHttp(s, snapshot.services[s] ?? {}));
  return connectorsFrom('replay', http, async () => ({ ok: true, latencyMs: 0 }));
}

export function liveHttp(
  urls: Record<ServiceName, string>,
  timeoutMs: number,
  fetchImpl: typeof fetch = fetch,
) {
  return perService((s) => new FetchHttp(s, urls[s], timeoutMs, fetchImpl));
}

export function liveConnectors(
  urls: Record<ServiceName, string>,
  timeoutMs: number,
  fetchImpl: typeof fetch = fetch,
): Connectors {
  const http = liveHttp(urls, timeoutMs, fetchImpl);
  return connectorsFrom('live', http, async (service) => {
    const started = performance.now();
    try {
      await http[service].get('/health', z.unknown());
      return { ok: true, latencyMs: Math.round(performance.now() - started) };
    } catch (error) {
      return {
        ok: false,
        latencyMs: Math.round(performance.now() - started),
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });
}
