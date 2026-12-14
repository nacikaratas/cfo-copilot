/**
 * A standalone MCP client (the official SDK) talking to the copilot's Streamable HTTP endpoint: what Claude Desktop,
 * an IDE or another agent would see.  MCP_URL=http://localhost:3020/mcp npx tsx scripts/mcp-probe.ts
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

async function main(): Promise<void> {
  const client = new Client({ name: 'mcp-probe', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(process.env.MCP_URL ?? 'http://localhost:3020/mcp')),
  );
  const server = client.getServerVersion();
  console.log(`connected to ${server?.name} ${server?.version}\n`);

  const { tools } = await client.listTools();
  console.log('tools/list');
  for (const t of tools) {
    const args = Object.keys(
      (t.inputSchema.properties as Record<string, unknown> | undefined) ?? {},
    ).join(', ');
    console.log(
      `  ${t.name.padEnd(26)} readOnly=${String(t.annotations?.readOnlyHint)}  args: {${args}}`,
    );
  }
  const { prompts } = await client.listPrompts();
  const { resources } = await client.listResources();
  console.log(`prompts/list    ${prompts.map((p) => p.name).join(', ')}`);
  console.log(`resources/list  ${resources.map((r) => r.uri).join(', ')}\n`);

  const result = await client.callTool({ name: 'get_procurement_pipeline', arguments: {} });
  const text = (result.content as { type: string; text: string }[])[0]?.text ?? '';
  console.log('tools/call get_procurement_pipeline {}');
  console.log(`  _meta: ${JSON.stringify(result._meta)}`);
  console.log(JSON.stringify(JSON.parse(text), null, 2).replace(/^/gm, '  '));
  await client.close();
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
