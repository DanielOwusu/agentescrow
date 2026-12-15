/**
 * buyer-treasury: a reference buyer agent.
 *
 *  1. find providers with the 'rates' capability, ranked by escrow-backed reputation (not raw feedback)
 *  2. ask the best one for a quote (paying its x402 fee if it charges one)
 *  3. check the quote: the quoting wallet must own (or be the agentWallet of) the agent, price within budget
 *  4. create the job on the ERC-8183 core with the AgentEscrow hook, wait for setBudget, check, fund
 *  5. wait for the outcome and verify the receipt independently
 */
import { parseAbi, type Address } from "viem";
import { JobStatus, type AgentEscrow, type HookMode } from "@agentescrow/sdk";
import { quoteEndpointOf, ratesRequest, registrationOf, sleep, type RateSymbol } from "@agentescrow/agents-common";

const identityAbi = parseAbi([
  "function ownerOf(uint256 tokenId) view returns (address)",
  "function getAgentWallet(uint256 agentId) view returns (address)",
]);

export interface HireOptions {
  ae: AgentEscrow;
  symbols: RateSymbol[];
  /** Hard cap on what this buyer will escrow for one job (token base units). */
  maxBudget: bigint;
  /** Tokens the buyer accepts. */
  tokens: Address[];
  mode?: HookMode;
  minConfidence?: number;
  /** New providers with no escrow history to consider (ERC-8004 agent IDs). */
  candidates?: bigint[];
  /** Hire this agent only (still requires the 'rates' capability and passes every other check). */
  agentId?: bigint;
  /** fetch for the quote call. Pass an x402-wrapped fetch to pay quote fees. */
  quoteFetch?: typeof fetch;
  expiresInSeconds?: number;
  timeoutMs?: number;
  pollMs?: number;
  log?: (m: string) => void;
}

export interface HireResult {
  jobId: bigint;
  agentId: bigint;
  provider: Address;
  budget: bigint;
  status: JobStatus;
  verified: boolean;
  quoteStatus: number;
}

interface Quote {
  ok: boolean;
  agentId: string;
  provider: Address;
  price: { token: Address; amount: string };
}

export async function hire(o: HireOptions): Promise<HireResult> {
  const { ae } = o;
  const log = (m: string) => (o.log ?? console.log)(`[buyer] ${m}`);
  const pollMs = o.pollMs ?? 2000;
  const deadline = Date.now() + (o.timeoutMs ?? 10 * 60_000);

  // 1. discovery by verified reputation
  const found = (
    await ae.findProviders({ capability: "rates", minConfidence: o.minConfidence, candidates: [...(o.candidates ?? []), ...(o.agentId ? [o.agentId] : [])], mode: "both" })
  ).filter((p) => o.agentId === undefined || p.agentId === o.agentId);
  if (found.length === 0) throw new Error("no provider with the 'rates' capability matched");
  const request = ratesRequest(o.symbols);

  // 2-3. walk the ranking: the first provider whose quote passes every check gets the job
  let chosen: { pick: (typeof found)[number]; q: Quote; quoted: bigint; status: number } | undefined;
  for (const pick of found) {
    log(`candidate agent ${pick.agentId}: jobs ${pick.reputation.jobs}, successRate ${pick.reputation.successRate ?? "n/a"}, confidence ${pick.reputation.confidence}`);
    try {
      const r = await quoteFrom(o, pick.agentId, request);
      chosen = { pick, ...r };
      break;
    } catch (e) {
      log(`  skipped: ${(e as Error).message}`);
    }
  }
  if (!chosen) throw new Error("no provider returned an acceptable quote");
  const { pick, q, quoted } = chosen;
  const provider = q.provider;
  log(`quote: ${quoted} of ${q.price.token} from ${provider} (HTTP ${chosen.status})`);

  // 4. create, wait for the provider's price, check it, fund
  const now = (await ae.publicClient.getBlock()).timestamp;
  const { jobId } = await ae.createJob({
    provider,
    providerAgentId: pick.agentId,
    expiresAt: now + BigInt(o.expiresInSeconds ?? 3600),
    description: request,
    mode: o.mode ?? "strict",
  });
  log(`created job ${jobId} (${o.mode ?? "strict"} hook)`);
  let job = await ae.getJob(jobId);
  while (job.budget === 0n) {
    if (Date.now() > deadline) throw new Error(`job ${jobId}: provider never set a budget`);
    await sleep(pollMs);
    job = await ae.getJob(jobId);
  }
  if (job.budget > quoted || job.paymentToken.toLowerCase() !== q.price.token.toLowerCase()) {
    throw new Error(`job ${jobId}: provider set ${job.budget} of ${job.paymentToken}, quote was ${quoted} of ${q.price.token}; not funding`);
  }
  await ae.fund(jobId, { token: job.paymentToken, budget: job.budget });
  log(`funded job ${jobId} with ${job.budget}`);

  // 5. wait for the verdict, then verify the receipt ourselves
  while (job.status < JobStatus.Completed) {
    if (Date.now() > deadline) break;
    await sleep(pollMs);
    job = await ae.getJob(jobId);
  }
  let verified = false;
  if (job.status === JobStatus.Completed || job.status === JobStatus.Rejected) {
    // Load-balanced RPCs can serve the settlement block a moment late, so a check right after settling can miss
    // the outcome logs (E44). Retry a few times before reporting FAIL.
    let v = await ae.verifyReceipt(jobId).catch(() => ({ pass: false }));
    for (let i = 0; i < 4 && !v.pass; i++) {
      await sleep(pollMs);
      v = await ae.verifyReceipt(jobId).catch(() => ({ pass: false }));
    }
    verified = v.pass;
    log(`job ${jobId}: ${JobStatus[job.status]}; receipt verify ${v.pass ? "PASS" : "FAIL"}`);
  } else {
    log(`job ${jobId}: still ${JobStatus[job.status]} at timeout (claimRefund after expiry)`);
  }
  return { jobId, agentId: pick.agentId, provider, budget: job.budget, status: job.status, verified, quoteStatus: chosen.status };
}


/** Fetches and checks one provider's quote: it must come from the agent's controller and fit our limits. */
async function quoteFrom(o: HireOptions, agentId: bigint, request: string): Promise<{ q: Quote; quoted: bigint; status: number }> {
  const { ae } = o;
  const ep = quoteEndpointOf(await registrationOf(ae, agentId));
  if (!ep) throw new Error("no HTTP quote endpoint");
  let res: Response;
  try {
    res = await (o.quoteFetch ?? fetch)(`${ep}?request=${encodeURIComponent(request)}`, { signal: AbortSignal.timeout(20_000) });
  } catch (e) {
    throw new Error(`quote endpoint unreachable (${((e as Error).cause as Error | undefined)?.message ?? (e as Error).message})`);
  }
  if (res.status === 402) throw new Error("provider charges for quotes (x402); pass an x402-enabled quoteFetch");
  if (!res.ok) throw new Error(`quote failed: HTTP ${res.status}`);
  const q = (await res.json()) as Quote;
  if (BigInt(q.agentId) !== agentId) throw new Error("quote is for a different agent");
  const [owner, wallet] = await Promise.all([
    ae.publicClient.readContract({ address: ae.deployment.identityRegistry, abi: identityAbi, functionName: "ownerOf", args: [agentId] }),
    ae.publicClient
      .readContract({ address: ae.deployment.identityRegistry, abi: identityAbi, functionName: "getAgentWallet", args: [agentId] })
      .catch(() => "0x0000000000000000000000000000000000000000" as Address),
  ]);
  if (![owner, wallet].some((a) => a.toLowerCase() === q.provider.toLowerCase())) throw new Error("quoting wallet does not control the agent");
  const quoted = BigInt(q.price.amount);
  if (quoted > o.maxBudget) throw new Error(`quote ${quoted} exceeds max budget ${o.maxBudget}`);
  if (!o.tokens.some((t) => t.toLowerCase() === q.price.token.toLowerCase())) throw new Error(`token ${q.price.token} not accepted`);
  return { q, quoted, status: res.status };
}
