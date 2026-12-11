import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createBridgeServer, type BridgeOptions } from "./server.js";
import { bridgeOptionsFromEnv } from "./config.js";
import { agentCard, handleA2A } from "./a2a.js";

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : undefined;
}

/** In-process MCP client so the A2A endpoint reuses exactly the same tool logic. */
async function toolCaller(opts: BridgeOptions) {
  const server = createBridgeServer(opts);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: "a2a-adapter", version: "0.1.0" });
  await client.connect(b);
  return async (name: string, args: Record<string, unknown>) => {
    const r = (await client.callTool({ name, arguments: args })) as { content: Array<{ text?: string }>; isError?: boolean };
    const t = r.content[0]?.text ?? "";
    if (r.isError) throw new Error(t);
    return JSON.parse(t);
  };
}

export async function startHttp(opts: BridgeOptions, port: number, baseUrl: string, token?: string) {
  const spendState = { spent: 0n };
  const shared = { ...opts, spendState };
  const call = await toolCaller(shared);
  const http = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://x");
    try {
      if (url.pathname === "/.well-known/agent-card.json") {
        res.writeHead(200, { "content-type": "application/json", "access-control-allow-origin": "*" });
        return res.end(JSON.stringify(agentCard(baseUrl, opts.ae), null, 2));
      }
      if (url.pathname === "/health") {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ ok: true, sending: !!opts.allowSend, chainId: opts.ae.deployment.chainId }));
      }
      if (token && req.headers.authorization !== `Bearer ${token}`) {
        res.writeHead(401, { "content-type": "application/json" });
        return res.end(JSON.stringify({ error: "missing or invalid bearer token" }));
      }
      if (url.pathname === "/mcp") {
        // Stateless Streamable HTTP: a fresh server+transport per request (spend cap shared via spendState).
        const server = createBridgeServer(shared);
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
        res.on("close", () => {
          void transport.close();
          void server.close();
        });
        await server.connect(transport);
        return transport.handleRequest(req, res, req.method === "POST" ? await readBody(req) : undefined);
      }
      if (url.pathname === "/a2a" && req.method === "POST") {
        const body = (await readBody(req)) as Parameters<typeof handleA2A>[0];
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify(await handleA2A(body, call)));
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "not found" }));
    } catch (e) {
      if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: (e as Error).message }));
    }
  });
  await new Promise<void>((r) => http.listen(port, r));
  return http;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.PORT ?? 8790);
  const base = process.env.PUBLIC_URL ?? `http://localhost:${port}`;
  await startHttp(bridgeOptionsFromEnv(), port, base, process.env.BRIDGE_TOKEN);
  console.log(`AgentEscrow bridge: MCP ${base}/mcp  A2A ${base}/a2a  card ${base}/.well-known/agent-card.json`);
}
