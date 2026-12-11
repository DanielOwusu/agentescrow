import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createPublicClient, decodeFunctionData, http, type Address } from "viem";
import { celo } from "viem/chains";
import { AgentEscrow, erc8183Abi, type Deployment } from "@agentescrow/sdk";
import { createBridgeServer, TOOL_NAMES } from "../src/server.js";
import { agentCard, handleA2A } from "../src/a2a.js";

const A = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Address;
const dep: Deployment = {
  chainId: 42220,
  core: A(1),
  evaluator: A(2),
  strictHook: A(3),
  openHook: A(4),
  identityRegistry: "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432",
  reputationRegistry: "0x8004BAa17C55a88189AE136b182e5fdA19dE9b63",
  selfRegistry: "0xaC3DF9ABf80d0F5c020C06B04Cced27763355944",
  tokens: { USDC: "0xcebA9300f2b948710d2653dD7B07f33A8B32118C" },
  deployedAtBlock: 0n,
};
// No network calls are made by the tests below (unsigned tx building only).
const ae = new AgentEscrow({ publicClient: createPublicClient({ chain: celo, transport: http("http://127.0.0.1:1") }), deployment: dep });

async function connect() {
  const server = createBridgeServer({ ae });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(b);
  return client;
}

const parse = (r: unknown) => JSON.parse((r as { content: { text: string }[] }).content[0]!.text);

describe("MCP bridge", () => {
  it("exposes all tools with descriptions written for an LLM", async () => {
    const c = await connect();
    const { tools } = await c.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...TOOL_NAMES].sort());
    for (const t of tools) expect((t.description ?? "").length).toBeGreaterThan(60);
  });

  it("create_job returns an unsigned tx to the core with the right hook (keyless default)", async () => {
    const c = await connect();
    const r = parse(await c.callTool({ name: "create_job", arguments: { provider: A(9), providerAgentId: "12", description: "USD/KES", mode: "strict" } }));
    expect(r.sent).toBe(false);
    const t = r.transactions[0];
    expect(t.to).toBe(dep.core);
    expect(t.chainId).toBe(42220);
    const dec = decodeFunctionData({ abi: erc8183Abi, data: t.data });
    expect(dec.functionName).toBe("createJob");
    expect(dec.args?.[1]).toBe(dep.evaluator);
    expect(dec.args?.[4]).toBe(dep.strictHook);
    expect(dec.args?.[5]).toBe(12n);
  });

  it("set_budget refuses tokens outside the allowlist", async () => {
    const c = await connect();
    const r = (await c.callTool({ name: "set_budget", arguments: { jobId: "1", token: A(77), amount: "1000" } })) as { isError?: boolean };
    expect(r.isError).toBe(true);
  });

  it("rejects malformed addresses", async () => {
    const c = await connect();
    const r = (await c.callTool({ name: "create_job", arguments: { provider: "0x123", providerAgentId: "1", description: "x" } })) as { isError?: boolean };
    expect(r.isError).toBe(true);
  });
});

describe("A2A", () => {
  it("agent card has both A2A 1.0 and 0.3 fields and a hire skill", () => {
    const card = agentCard("https://bridge.example", ae);
    expect(card.supportedInterfaces[0]).toMatchObject({ url: "https://bridge.example/a2a", protocolBinding: "JSONRPC", protocolVersion: "1.0" });
    expect(card.protocolVersion).toBe("0.3.0");
    expect(card.skills.map((s) => s.id)).toContain("hire");
  });

  it("message/send with a hire data part maps to create_job", async () => {
    const calls: string[] = [];
    const res = (await handleA2A(
      { jsonrpc: "2.0", id: 1, method: "message/send", params: { message: { parts: [{ kind: "data", data: { provider: A(9), providerAgentId: "1", description: "x" } }] } } },
      async (tool) => {
        calls.push(tool);
        return { ok: true };
      },
    )) as { result: { parts: { data: unknown }[] } };
    expect(calls).toEqual(["create_job"]);
    expect(res.result.parts[0]!.data).toEqual({ ok: true });
  });

  it("unknown methods return JSON-RPC -32601", async () => {
    const res = (await handleA2A({ jsonrpc: "2.0", id: 2, method: "tasks/get" }, async () => ({}))) as { error: { code: number } };
    expect(res.error.code).toBe(-32601);
  });
});
