// Produces docs/screenshots/* and GIF frames from the running ecosystem:
//   docker compose -f docker-compose.ecosystem.yml --profile demo up -d --build   (+ scripts/seed-ecosystem.sh, seed-scenario)
import { execSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = path.join(ROOT, 'docs/screenshots');
const FRAMES = path.join(ROOT, 'docs/.gif-frames');
const WEB = process.env.WEB_URL ?? 'http://localhost:3021';
mkdirSync(OUT, { recursive: true });
rmSync(FRAMES, { recursive: true, force: true });
mkdirSync(FRAMES, { recursive: true });

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
let frame = 0;
const gifFrame = async () => page.screenshot({ path: path.join(FRAMES, `f${String(frame++).padStart(2, '0')}.png`) });
const shot = (name, opts = {}) => page.screenshot({ path: path.join(OUT, name), ...opts });
const answers = () => page.locator('[data-testid=answer]');

async function ask(text) {
  const before = await answers().count();
  await page.fill('textarea', text);
  await gifFrame();
  await page.click('button.primary');
  await page.waitForFunction((n) => document.querySelectorAll('[data-testid=answer]').length > n, before, { timeout: 30000 });
  await page.waitForTimeout(400);
}
async function newConversation() {
  await page.click('text=+ new conversation');
}

// 1. The headline question, in Turkish, live against the five services
await page.goto(WEB);
await page.waitForSelector('text=ledger-core · day 01');
await page.waitForTimeout(500);
await gifFrame();
await ask('Bu ay nakit durumumuz ne, riskli işlem var mı, hangi stoklar kritik?');
await gifFrame();
await shot('01-headline-question-tr.png', { fullPage: true });

// 2. Every tool: the morning brief in English
await newConversation();
await ask('Give me the morning brief');
await gifFrame();
await shot('02-morning-brief-en.png', { fullPage: true });

// 3. Transparent tool calls: open the fraud and procurement results
const last = answers().last();
await last.locator('summary:has-text("get_cash_position")').click();
await last.locator('summary:has-text("get_procurement_pipeline")').click();
await page.waitForTimeout(200);
await gifFrame();
await last.locator('.tools').screenshot({ path: path.join(OUT, '03-transparent-tool-calls.png') });

// 4. Grounding guard: a (simulated) model that invents a figure
await page.goto(`${WEB}/?api=http://localhost:3022`);
await page.waitForSelector('text=hallucinating-demo');
await newConversation();
await ask('What is our cash position?');
await gifFrame();
await shot('04-grounding-guard.png');

// 5. Partial outage: fraudshield is down, the answer covers the rest and says what is missing
execSync('docker stop ledgerline-fraud-api-1', { stdio: 'ignore' });
await page.waitForTimeout(16000); // let the 15 s fraud cache entry expire
await page.goto(WEB);
await page.waitForSelector('text=ledger-core · day 01');
await newConversation();
await ask('Riskli işlem var mı, stoklar ne durumda?');
await gifFrame();
await page.waitForTimeout(3500); // health probe of the stopped service times out
await page.evaluate(() => window.scrollTo(0, 0));
await shot('05-partial-outage.png', { fullPage: true });
execSync('docker start ledgerline-fraud-api-1', { stdio: 'ignore' });

// 6. Swagger
await page.goto('http://localhost:3020/docs');
await page.waitForSelector('text=cfo-copilot');
await page.waitForTimeout(800);
await shot('06-swagger.png');

// 7. Any MCP client: tools/list + tools/call over Streamable HTTP (scripts/mcp-probe.ts)
const output = execSync('npx tsx scripts/mcp-probe.ts', { cwd: ROOT, encoding: 'utf8' });
const escape = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
await page.setViewportSize({ width: 1300, height: 700 });
await page.setContent(`<html><body style="margin:0;background:#0d1117;color:#e6edf3;font:13px/1.5 ui-monospace,Consolas,monospace">
  <div style="padding:18px 22px"><div style="color:#8b949e">$ npx tsx scripts/mcp-probe.ts   # MCP SDK client -> POST http://localhost:3020/mcp</div>
  <pre style="white-space:pre-wrap;margin:10px 0 0">${escape(output)}</pre></div></body></html>`);
await shot('07-mcp-client.png', { fullPage: true });

await browser.close();
console.log(`screenshots in ${OUT}, ${frame} GIF frames in ${FRAMES}`);
