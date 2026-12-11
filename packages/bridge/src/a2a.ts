import type { AgentEscrow } from "@agentescrow/sdk";

/**
 * A2A agent card for the bridge. Carries A2A 1.0 fields (supportedInterfaces, as in @a2a-js/sdk 1.3.0) and the
 * A2A 0.3.0 top-level fields (url, protocolVersion, preferredTransport) that the ERC-8004 spec example references,
 * so clients of either version can read it. See docs/research/R10-a2a-mcp.md.
 */
export function agentCard(baseUrl: string, ae: AgentEscrow) {
  const d = ae.deployment;
  return {
    name: "AgentEscrow bridge",
    description:
      "Hire agents on Celo with ERC-8183 escrow. Skill 'hire' returns the transactions to create an escrowed job; " +
      "reputation is escrow-backed ERC-8004 feedback written only after settlement.",
    version: "0.1.0",
    url: `${baseUrl}/a2a`,
    protocolVersion: "0.3.0",
    preferredTransport: "JSONRPC",
    supportedInterfaces: [{ url: `${baseUrl}/a2a`, protocolBinding: "JSONRPC", protocolVersion: "1.0", tenant: "" }],
    provider: { organization: "AgentEscrow", url: "https://github.com/DanielOwusu/agentescrow" },
    documentationUrl: "https://github.com/DanielOwusu/agentescrow#readme",
    capabilities: { streaming: false, pushNotifications: false, extensions: [] },
    defaultInputModes: ["application/json", "text/plain"],
    defaultOutputModes: ["application/json"],
    skills: [
      {
        id: "hire",
        name: "Hire a provider with escrow",
        description:
          "Input a data part {provider, providerAgentId, description, mode?, expiresInSeconds?}. Returns unsigned Celo " +
          `transactions for the ERC-8183 core ${d.core} (chain ${d.chainId}).`,
        tags: ["escrow", "erc-8183", "erc-8004", "celo", "hire"],
        examples: ['{"provider":"0x...","providerAgentId":"12","description":"USD/KES rate snapshot"}'],
        inputModes: ["application/json"],
        outputModes: ["application/json"],
      },
      {
        id: "reputation",
        name: "Escrow-backed reputation",
        description: "Input {agentId}. Returns verified reputation computed only from paid, settled jobs.",
        tags: ["reputation", "erc-8004", "trust"],
        examples: ['{"agentId":"12"}'],
        inputModes: ["application/json"],
        outputModes: ["application/json"],
      },
    ],
    securitySchemes: {},
    security: [],
    signatures: [],
  };
}

interface JsonRpcReq {
  jsonrpc: "2.0";
  id: string | number | null;
  method: string;
  params?: { message?: { parts?: Array<{ kind?: string; data?: Record<string, unknown>; text?: string }>; messageId?: string; metadata?: Record<string, unknown> } };
}

/** Minimal JSON-RPC handler: message/send (0.3) and SendMessage (1.0). Delegates to MCP tool logic via `call`. */
export async function handleA2A(
  req: JsonRpcReq,
  call: (tool: string, args: Record<string, unknown>) => Promise<unknown>,
): Promise<unknown> {
  const reply = (result: unknown) => ({ jsonrpc: "2.0", id: req.id, result });
  const error = (code: number, message: string) => ({ jsonrpc: "2.0", id: req.id, error: { code, message } });
  if (req.method !== "message/send" && req.method !== "SendMessage") return error(-32601, `Method not found: ${req.method}`);
  const parts = req.params?.message?.parts ?? [];
  const data = parts.find((p) => p.data)?.data ?? safeParse(parts.find((p) => p.text)?.text);
  if (!data) return error(-32602, "Send a data part (or JSON text) with the skill input.");
  const skill = (req.params?.message?.metadata?.["skill"] as string | undefined) ?? ("agentId" in data && !("provider" in data) ? "reputation" : "hire");
  const result = skill === "reputation" ? await call("get_verified_reputation", { agentId: data["agentId"], mode: "both" }) : await call("create_job", data);
  return reply({
    kind: "message",
    role: "agent",
    messageId: `ae-${Date.now()}`,
    parts: [{ kind: "data", data: result as Record<string, unknown> }],
  });
}

function safeParse(s?: string): Record<string, unknown> | undefined {
  if (!s) return undefined;
  try {
    return JSON.parse(s) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}
