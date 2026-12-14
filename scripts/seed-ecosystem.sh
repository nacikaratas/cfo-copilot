#!/usr/bin/env sh
# Loads demo data into the five Ledgerline services through their own public APIs.
# Run after: docker compose -f docker-compose.ecosystem.yml up -d --build
set -e
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"

echo "ledger-core: demo company (chart of accounts + journal entries)"
(cd "$ROOT/ledger-core" && API_URL=http://localhost:4101 npx --yes tsx scripts/seed.ts)

echo "stockwise: products, warehouses, 120 days of movements"
(cd "$ROOT/stockwise" && API_URL=http://localhost:4102 npx --yes tsx scripts/seed.ts)

echo "reconcile-ai: sample month (CSV + camt.053 + ledger), then reconcile"
curl -fsS -X POST "http://localhost:4103/demo/seed" > /dev/null

echo "fraudshield: 600 simulated transactions with injected fraud (scored by the worker)"
curl -fsS -X POST "http://localhost:4104/v1/simulate" -H 'content-type: application/json' -d '{"count": 600}' > /dev/null

echo "procurepilot: seeded on start-up (SEED_DEMO=true)"
curl -fsS "http://localhost:4105/v1/reports/overview"
echo
echo "done"
