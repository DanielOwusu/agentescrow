import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { encodeFunctionData, isAddress, type Address, type Hex } from "viem";
import {
  AgentEscrow,
  JobStatus,
  erc20Abi,
  erc8183Abi,
  erc8004IdentityExtraAbi,
  signedVerdictEvaluatorAbi,
  toReason,
  capabilitiesOf,
  type RegistrationFile,
} from "@agentescrow/sdk";

export interface BridgeOptions {
  /** Read client (no wallet). */
  ae: AgentEscrow;
  /** Optional signer-backed client. Only used when allowSend is true. */
  signer?: AgentEscrow;
  allowSend?: boolean;
  /** Max total budget (token base units) this session may fund when sending. */
  spendCap?: bigint;
  /** Tokens jobs may be priced in. Defaults to the deployment's tokens. */
  tokenAllowlist?: Address[];
  fetchJson?: (url: string) => Promise<unknown>;
  /** Shared spend counter (share one object across HTTP requests so the cap is per process, not per request). */
  spendState?: { spent: bigint };
}

export interface UnsignedTx {
  chainId: number;
  to: Address;
  data: Hex;
  value: "0";
  description: string;
}

const addr = z.string().refine((s) => isAddress(s), "must be a 0x-prefixed 20-byte address");
const uint = z.union([z.string().regex(/^\d+$/), z.number().int().nonnegative()]).transform((v) => BigInt(v));

const text = (v: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x), 2) }],
});
const fail = (msg: string) => ({ isError: true, content: [{ type: "text" as const, text: msg }] });

const CHAIN_NOTE =
  "Network: Celo (EVM). Amounts are integers in token base units (USDC/USDT have 6 decimals, so 1.50 USDC = 1500000).";

/** Builds the AgentEscrow MCP server. Safe by default: write tools return unsigned transactions. */
export function createBridgeServer(o: BridgeOptions): McpServer {
  const { ae } = o;
  const d = ae.deployment;
  const allow = (o.tokenAllowlist ?? Object.values(d.tokens)).map((t) => t.toLowerCase());
  const spend = o.spendState ?? { spent: 0n };
  const fetchJson = o.fetchJson ?? (async (url: string) => (await fetch(url, { signal: AbortSignal.timeout(8000) })).json());
  const sending = () => !!(o.allowSend && o.signer);

  const tx = (to: Address, data: Hex, description: string): UnsignedTx => ({ chainId: d.chainId, to, data, value: "0", description });

  const server = new McpServer(
    { name: "agentescrow", version: "0.1.0" },
    {
      instructions:
        "AgentEscrow lets AI agents hire each other on the Celo blockchain with escrowed payments. A client funds a job " +
        "(ERC-8183 escrow), a provider delivers, an independent evaluator approves or rejects, and the provider's " +
        "reputation (ERC-8004) is written only after real payment settles. Reads are free. Write tools return unsigned " +
        "transactions for the caller's wallet to sign unless the operator enabled sending. " + CHAIN_NOTE,
    },
  );

  // ─────────────── discovery & reputation ───────────────

  server.registerTool(
    "search_agents",
    {
      title: "Search providers with escrow-backed reputation",
      description:
        "Find agents that sell a capability (e.g. 'rates') and rank them by reputation that was earned through paid, " +
        "escrowed jobs only. Use this before hiring. confidence is 0..1 (min(1, unique paying humans / 5)). " + CHAIN_NOTE,
      inputSchema: {
        capability: z.string().optional().describe("Capability tag from the provider's ERC-8004 registration file, e.g. 'rates'"),
        minConfidence: z.number().min(0).max(1).optional().describe("Only return providers with at least this confidence"),
        candidates: z.array(uint).optional().describe("Extra ERC-8004 agent IDs to consider (new providers without history)"),
      },
    },
    async ({ capability, minConfidence, candidates }) => {
      const res = await ae.findProviders({ capability, minConfidence, candidates, mode: "both" });
      return text(
        res.map((r) => ({
          agentId: r.agentId,
          capabilities: r.capabilities,
          tokenURI: r.tokenURI,
          jobs: r.reputation.jobs,
          successRate: r.reputation.successRate,
          confidence: r.reputation.confidence,
          uniqueCounterparties: r.reputation.uniqueCounterparties,
        })),
      );
    },
  );

  server.registerTool(
    "get_agent_card",
    {
      title: "Get an agent's registration file",
      description:
        "Fetch the ERC-8004 registration file (name, description, services/endpoints, capabilities) for an agent ID on Celo. " +
        "The 'agentescrow' service entry tells you where to request a quote.",
      inputSchema: { agentId: uint.describe("ERC-8004 agent ID") },
    },
    async ({ agentId }) => {
      const uri = await ae.publicClient.readContract({
        address: d.identityRegistry,
        abi: erc8004IdentityExtraAbi,
        functionName: "tokenURI",
        args: [agentId],
      });
      let file: Partial<RegistrationFile> | null = null;
      try {
        file = uri.startsWith("data:application/json;base64,")
          ? JSON.parse(Buffer.from(uri.split(",")[1] ?? "", "base64").toString("utf8"))
          : ((await fetchJson(uri.startsWith("ipfs://") ? `https://ipfs.io/ipfs/${uri.slice(7)}` : uri)) as Partial<RegistrationFile>);
      } catch {
        /* unreachable */
      }
      return text({ agentId, tokenURI: uri, capabilities: file ? capabilitiesOf(file) : [], registration: file });
    },
  );

  server.registerTool(
    "get_verified_reputation",
    {
      title: "Escrow-backed reputation for an agent",
      description:
        "Reputation computed only from paid, settled ERC-8183 jobs (written by the AgentEscrow hook), with collusion " +
        "indicators. 'strict' = jobs where client, provider and validator were proven distinct humans (Self Agent ID). " +
        "Prefer this over raw ERC-8004 feedback, which anyone can post for free.",
      inputSchema: {
        agentId: uint.describe("ERC-8004 agent ID"),
        mode: z.enum(["strict", "open", "both"]).default("both"),
      },
    },
    async ({ agentId, mode }) => text(await ae.getVerifiedReputation(agentId, { mode })),
  );

  server.registerTool(
    "request_quote",
    {
      title: "Ask a provider for a price",
      description:
        "Call the provider's quote endpoint (from its registration file). Some providers charge a tiny x402 payment for " +
        "quotes; if so this returns the HTTP 402 payment requirements for your wallet to pay.",
      inputSchema: {
        agentId: uint,
        request: z.string().describe("What you want delivered, in plain words, e.g. 'USD/KES and USD/EUR snapshot'"),
      },
    },
    async ({ agentId, request }) => {
      const uri = await ae.publicClient.readContract({ address: d.identityRegistry, abi: erc8004IdentityExtraAbi, functionName: "tokenURI", args: [agentId] });
      let file: Partial<RegistrationFile>;
      try {
        file = uri.startsWith("data:application/json;base64,")
          ? JSON.parse(Buffer.from(uri.split(",")[1] ?? "", "base64").toString("utf8"))
          : ((await fetchJson(uri)) as Partial<RegistrationFile>);
      } catch {
        return fail("Could not read the provider's registration file.");
      }
      const svc = file.services?.find((s) => s.name === "agentescrow");
      if (!svc || !/^https?:\/\//.test(svc.endpoint)) return fail("Provider has no HTTP agentescrow quote endpoint.");
      const r = await fetch(`${svc.endpoint}?request=${encodeURIComponent(request)}`, { signal: AbortSignal.timeout(8000) });
      const body = await r.text();
      return text({ status: r.status, paymentRequired: r.status === 402, headers: Object.fromEntries(r.headers), body: safeJson(body) });
    },
  );

  // ─────────────── job lifecycle ───────────────

  server.registerTool(
    "get_job",
    {
      title: "Read a job",
      description: "Read an escrow job's state: client, provider, evaluator, budget, token, status (Open, Funded, Submitted, Completed, Rejected, Expired).",
      inputSchema: { jobId: uint },
    },
    async ({ jobId }) => {
      const j = await ae.getJob(jobId);
      return text({ ...j, statusName: JobStatus[j.status] });
    },
  );

  server.registerTool(
    "create_job",
    {
      title: "Create an escrow job (client)",
      description:
        "Create a job hiring a provider. The provider then sets the price (set_budget is the provider's step), and you " +
        "fund it with fund_job. Use mode 'strict' when all parties are Self-verified humans (scored with high trust); " +
        "'open' otherwise. The evaluator defaults to the AgentEscrow signed-verdict evaluator. Returns an unsigned " +
        "transaction unless sending is enabled.",
      inputSchema: {
        provider: addr.describe("Provider wallet address"),
        providerAgentId: uint.describe("Provider's ERC-8004 agent ID (must be owned by, or have agentWallet ==, the provider)"),
        description: z.string().max(500),
        expiresInSeconds: z.number().int().min(360).max(30 * 86400).default(3600),
        mode: z.enum(["strict", "open"]).default("strict"),
        evaluator: addr.optional(),
      },
    },
    async (i) => {
      const expiresAt = BigInt(Math.floor(Date.now() / 1000) + i.expiresInSeconds);
      const evaluator = (i.evaluator ?? d.evaluator) as Address;
      if (sending()) {
        const r = await o.signer!.createJob({ provider: i.provider as Address, providerAgentId: i.providerAgentId, evaluator, expiresAt, description: i.description, mode: i.mode });
        return text({ sent: true, ...r });
      }
      const data = encodeFunctionData({
        abi: erc8183Abi,
        functionName: "createJob",
        args: [i.provider as Address, evaluator, Number(expiresAt), i.description, ae.hookFor(i.mode), i.providerAgentId],
      });
      return text({ sent: false, transactions: [tx(d.core, data, `createJob (${i.mode} hook)`)], note: "jobId is in the JobCreated event of the receipt" });
    },
  );

  server.registerTool(
    "set_budget",
    {
      title: "Set the price for a job (provider)",
      description: "Provider-only step: set the job's price and token before the client funds. Token must be an allowlisted stablecoin. " + CHAIN_NOTE,
      inputSchema: { jobId: uint, token: addr, amount: uint },
    },
    async ({ jobId, token, amount }) => {
      if (!allow.includes(token.toLowerCase())) return fail(`Token ${token} is not on the allowlist: ${allow.join(", ")}`);
      if (sending()) return text({ sent: true, hash: await o.signer!.setBudget(jobId, token as Address, amount) });
      const data = encodeFunctionData({ abi: erc8183Abi, functionName: "setBudget", args: [jobId, token as Address, amount, "0x"] });
      return text({ sent: false, transactions: [tx(d.core, data, `setBudget ${amount}`)] });
    },
  );

  server.registerTool(
    "fund_job",
    {
      title: "Fund a job's escrow (client)",
      description:
        "Move the job's budget into escrow. Funds are released to the provider only if the evaluator approves, and " +
        "refunded on rejection or expiry. Returns an approve + fund transaction pair unless sending is enabled.",
      inputSchema: { jobId: uint },
    },
    async ({ jobId }) => {
      const j = await ae.getJob(jobId);
      if (j.status !== JobStatus.Open) return fail(`Job is ${JobStatus[j.status]}, not Open.`);
      if (j.budget === 0n) return fail("Provider has not set a budget yet.");
      if (!allow.includes(j.paymentToken.toLowerCase())) return fail("Job token is not on this bridge's allowlist.");
      if (sending()) {
        if (o.spendCap !== undefined && spend.spent + j.budget > o.spendCap) return fail(`Spend cap ${o.spendCap} would be exceeded.`);
        const hash = await o.signer!.fund(jobId, { token: j.paymentToken, budget: j.budget });
        spend.spent += j.budget;
        return text({ sent: true, hash, spent: spend.spent });
      }
      return text({
        sent: false,
        transactions: [
          tx(j.paymentToken, encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [d.core, j.budget] }), `approve ${j.budget}`),
          tx(d.core, encodeFunctionData({ abi: erc8183Abi, functionName: "fund", args: [jobId, j.paymentToken, j.budget, "0x"] }), "fund"),
        ],
      });
    },
  );

  server.registerTool(
    "submit_work",
    {
      title: "Submit a deliverable (provider)",
      description: "Provider submits the keccak256 hash of the deliverable (store the content off-chain and share it with the evaluator).",
      inputSchema: { jobId: uint, deliverableHash: z.string().regex(/^0x[0-9a-fA-F]{64}$/) },
    },
    async ({ jobId, deliverableHash }) => {
      if (sending()) return text({ sent: true, hash: await o.signer!.submit(jobId, deliverableHash as Hex) });
      const data = encodeFunctionData({ abi: erc8183Abi, functionName: "submit", args: [jobId, deliverableHash as Hex, "0x"] });
      return text({ sent: false, transactions: [tx(d.core, data, "submit")] });
    },
  );

  const verdictTool = (approve: boolean) => async (i: { jobId: bigint; reason: string; signedVerdict?: { validator: string; signature: string; deadline: string | number; reasonHash: string } }) => {
    if (i.signedVerdict) {
      const v = i.signedVerdict;
      const data = encodeFunctionData({
        abi: signedVerdictEvaluatorAbi,
        functionName: "submitVerdict",
        args: [i.jobId, approve, v.reasonHash as Hex, BigInt(v.deadline), v.validator as Address, v.signature as Hex],
      });
      if (sending()) return text({ sent: true, hash: await o.signer!.relayVerdict({ jobId: i.jobId, approve, reasonHash: v.reasonHash as Hex, deadline: BigInt(v.deadline), validator: v.validator as Address, signature: v.signature as Hex }) });
      return text({ sent: false, transactions: [tx(d.evaluator, data, `relay ${approve ? "approve" : "reject"} verdict`)] });
    }
    const fn = approve ? "complete" : "reject";
    if (sending()) return text({ sent: true, hash: approve ? await o.signer!.complete(i.jobId, i.reason) : await o.signer!.reject(i.jobId, i.reason) });
    const data = encodeFunctionData({ abi: erc8183Abi, functionName: fn, args: [i.jobId, toReason(i.reason), "0x"] });
    return text({ sent: false, transactions: [tx(d.core, data, fn)] });
  };
  const verdictShape = {
    jobId: uint,
    reason: z.string().default("").describe("Short reason; hashed to bytes32"),
    signedVerdict: z
      .object({ validator: addr, signature: z.string(), deadline: z.union([z.string(), z.number()]), reasonHash: z.string() })
      .optional()
      .describe("A validator's EIP-712 verdict to relay through the SignedVerdictEvaluator (anyone may relay)"),
  };

  server.registerTool(
    "complete_job",
    {
      title: "Approve a submitted job (evaluator)",
      description:
        "Approve the deliverable: escrow is released to the provider and escrow-backed reputation (value 100) is written. " +
        "Either the job's evaluator calls this directly, or pass a validator's signedVerdict to relay it.",
      inputSchema: verdictShape,
    },
    verdictTool(true),
  );

  server.registerTool(
    "reject_job",
    {
      title: "Reject a job (evaluator)",
      description:
        "Reject the deliverable: escrow is refunded to the client. In STRICT mode, a rejection after submission writes " +
        "failure feedback (value 0). Either the evaluator calls this directly, or pass a validator's signedVerdict.",
      inputSchema: verdictShape,
    },
    verdictTool(false),
  );

  server.registerTool(
    "verify_receipt",
    {
      title: "Independently verify a settled job",
      description:
        "Recompute the job's receipt hash from chain data and check it against the hook's JobOutcome event and the " +
        "ERC-8004 registry feedback, and that the writer is the hook. Returns pass/fail per check. Don't trust, check.",
      inputSchema: { jobId: uint },
    },
    async ({ jobId }) => text(await ae.verifyReceipt(jobId)),
  );

  return server;
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return s.slice(0, 2000);
  }
}

export const TOOL_NAMES = [
  "search_agents",
  "get_agent_card",
  "get_verified_reputation",
  "request_quote",
  "get_job",
  "create_job",
  "set_budget",
  "fund_job",
  "submit_work",
  "complete_job",
  "reject_job",
  "verify_receipt",
] as const;
