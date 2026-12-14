import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
async function main() {
  const client = new Client({ name: 'probe', version: '0.0.1' });
  await client.connect(new StreamableHTTPClientTransport(new URL('http://localhost:3020/mcp')));
  const tools = await client.listTools();
  console.log(tools.tools.map((t) => `${t.name} ro=${t.annotations?.readOnlyHint}`).join('\n'));
  const r = await client.callTool({ name: 'get_procurement_pipeline', arguments: {} });
  console.log(JSON.stringify(r).slice(0, 600));
  console.log(
    (await client.listPrompts()).prompts.map((p) => p.name),
    (await client.listResources()).resources.map((r) => r.uri),
  );
  await client.close();
}
main();
