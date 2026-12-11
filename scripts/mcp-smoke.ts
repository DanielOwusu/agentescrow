/** Stock MCP client over Streamable HTTP: lists tools and calls read tools against a running bridge. */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const url = process.argv[2] ?? "http://localhost:8790/mcp";
const jobId = process.argv[3] ?? "1";
const client = new Client({ name: "mcp-smoke", version: "0" });
await client.connect(new StreamableHTTPClientTransport(new URL(url)));
const { tools } = await client.listTools();
console.log(`MCP tools (${tools.length}): ${tools.map((t) => t.name).join(", ")}`);
const text = (r: unknown) => (r as { content: { text: string }[] }).content[0]!.text;
const job = JSON.parse(text(await client.callTool({ name: "get_job", arguments: { jobId } })));
console.log(`get_job ${jobId}: ${job.statusName}, agent ${job.providerAgentId}`);
const v = JSON.parse(text(await client.callTool({ name: "verify_receipt", arguments: { jobId } })));
console.log(`verify_receipt ${jobId}: ${v.pass ? "PASS" : "FAIL"}`);
const rep = JSON.parse(text(await client.callTool({ name: "get_verified_reputation", arguments: { agentId: job.providerAgentId, mode: "both" } })));
console.log(`get_verified_reputation: jobs=${rep.jobs} successRate=${rep.successRate} confidence=${rep.confidence}`);
const unsigned = JSON.parse(text(await client.callTool({ name: "create_job", arguments: { provider: job.provider, providerAgentId: job.providerAgentId, description: "smoke", mode: "open" } })));
console.log(`create_job (dry run): sent=${unsigned.sent}, to=${unsigned.transactions[0].to}`);
await client.close();
if (!v.pass) process.exit(1);
console.log("MCP SMOKE OK");
