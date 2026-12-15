import {
  BaseError,
  getAbiItem,
  ContractFunctionRevertedError,
  decodeEventLog,
  keccak256,
  parseEventLogs,
  stringToHex,
  toHex,
  zeroAddress,
  type Abi,
  type Account,
  type Address,
  type Chain,
  type Hex,
  type Log,
  type PublicClient,
  type Transport,
  type WalletClient,
} from "viem";
import { celoTrustHookAbi, erc8004ReputationAbi, erc8183Abi, selfAgentRegistryAbi, signedVerdictEvaluatorAbi } from "./abi.js";
import { erc20Abi, erc8004IdentityExtraAbi, erc8004ReputationExtraAbi, selfExtraAbi } from "./abi-extra.js";
import { computeReceiptHash, type ReceiptFields } from "./receipt.js";
import { scoreReputation } from "./reputation.js";
import { capabilitiesOf, type RegistrationFile } from "./registration.js";
import {
  JobStatus,
  type Deployment,
  type HookMode,
  type Job,
  type OutcomeRecord,
  type SignedVerdict,
  type VerifiedReputation,
} from "./types.js";

export const FEEDBACK_TAG1 = "successRate";
export const FEEDBACK_TAG2 = "erc8183-escrow";
export const VERDICT_DOMAIN_NAME = "AgentEscrow SignedVerdictEvaluator";

export interface AgentEscrowOptions {
  publicClient: PublicClient<Transport, Chain | undefined>;
  walletClient?: WalletClient<Transport, Chain | undefined, Account | undefined>;
  deployment: Deployment;
  /** Max block span per eth_getLogs request. Default 5000: Forno rejects larger ranges (evidence E34-era tests). */
  logChunk?: bigint;
  /** Parallel eth_getLogs requests when scanning long ranges. Default 6. */
  logConcurrency?: number;
  /** Optional Celo fee currency (e.g. USDC adapter) for gas. VERIFY adapter address in Celo docs before use. */
  feeCurrency?: Address;
  /** Optional calldata suffix (attribution tag) appended to every write. */
  dataSuffix?: Hex;
  /**
   * Load-balanced RPCs (e.g. Forno) can answer from a node that has not yet seen the previous block, so a
   * pre-flight simulation can revert on state that already exists. A simulated revert is retried this many
   * times, `retryDelayMs` apart. A real revert repeats and is thrown. Default 3.
   */
  simulateRetries?: number;
  retryDelayMs?: number;
}

export interface CreateJobInput {
  provider: Address;
  providerAgentId: bigint;
  /** Defaults to the SignedVerdictEvaluator. */
  evaluator?: Address;
  /** Unix seconds; must be > now + 5 minutes (core rule). */
  expiresAt: bigint;
  description: string;
  mode?: HookMode;
}

export interface VerifyCheck {
  name: string;
  pass: boolean;
  detail: string;
}

export interface VerifyResult {
  jobId: bigint;
  pass: boolean;
  checks: VerifyCheck[];
  receipt?: Receipt;
}

export interface Receipt {
  version: 1;
  chainId: number;
  core: Address;
  hook: Address;
  jobId: string;
  agentId: string;
  client: Address;
  provider: Address;
  evaluator: Address;
  validator: Address | null;
  token: Address;
  budget: string;
  deliverable: Hex;
  terminalStatus: number;
  terminalStatusName: string;
  settledAt: string;
  scored: boolean;
  value: string;
  feedbackHash: Hex;
  formula: string;
  txs: { outcome: Hex; feedback: Hex | null };
}

/** Thrown when an operation needs a wallet but none was configured. */
export class NoWalletError extends Error {
  constructor() {
    super("This operation needs a walletClient with an account.");
  }
}

export class AgentEscrow {
  readonly publicClient: AgentEscrowOptions["publicClient"];
  readonly walletClient?: AgentEscrowOptions["walletClient"];
  readonly deployment: Deployment;
  private readonly logChunk: bigint;
  private readonly logConcurrency: number;
  private readonly feeCurrency?: Address;
  private readonly dataSuffix?: Hex;
  private readonly simulateRetries: number;
  private readonly retryDelayMs: number;

  constructor(o: AgentEscrowOptions) {
    this.publicClient = o.publicClient;
    this.walletClient = o.walletClient;
    this.deployment = o.deployment;
    this.logChunk = o.logChunk ?? 5_000n;
    this.logConcurrency = Math.max(1, o.logConcurrency ?? 6);
    this.feeCurrency = o.feeCurrency;
    this.dataSuffix = o.dataSuffix;
    this.simulateRetries = o.simulateRetries ?? 3;
    this.retryDelayMs = o.retryDelayMs ?? 1500;
  }

  hookFor(mode: HookMode = "strict"): Address {
    return mode === "strict" ? this.deployment.strictHook : this.deployment.openHook;
  }

  get hooks(): Address[] {
    return [this.deployment.strictHook, this.deployment.openHook];
  }

  // ─────────────────────────── writes ───────────────────────────

  private account(): Account {
    const a = this.walletClient?.account;
    if (!this.walletClient || !a) throw new NoWalletError();
    return a;
  }

  private async write(address: Address, abi: Abi, functionName: string, args: readonly unknown[]): Promise<Hex> {
    const account = this.account();
    const simulate = () =>
      this.publicClient.simulateContract({
        address,
        abi,
        functionName,
        args,
        account,
        ...(this.dataSuffix ? { dataSuffix: this.dataSuffix } : {}),
      } as never);
    let request: unknown;
    for (let attempt = 0; ; attempt++) {
      try {
        ({ request } = await simulate());
        break;
      } catch (e) {
        if (attempt >= this.simulateRetries || !(e instanceof BaseError) || !e.walk((x) => x instanceof ContractFunctionRevertedError)) throw e;
        await new Promise((r) => setTimeout(r, this.retryDelayMs));
      }
    }
    const hash = await this.walletClient!.writeContract({
      ...(request as object),
      ...(this.feeCurrency ? { feeCurrency: this.feeCurrency } : {}),
    } as never);
    const rcpt = await this.publicClient.waitForTransactionReceipt({ hash });
    if (rcpt.status !== "success") throw new Error(`tx reverted: ${hash}`);
    await this.waitForBlock(rcpt.blockNumber);
    return hash;
  }

  /** Waits (briefly) until the read RPC has caught up to `block`, so reads after a write see it. */
  private async waitForBlock(block: bigint): Promise<void> {
    for (let i = 0; i < 20; i++) {
      if ((await this.publicClient.getBlockNumber({ cacheTime: 0 })) >= block) return;
      await new Promise((r) => setTimeout(r, 500));
    }
  }

  async createJob(i: CreateJobInput): Promise<{ jobId: bigint; hash: Hex }> {
    const hash = await this.write(this.deployment.core, erc8183Abi as Abi, "createJob", [
      i.provider,
      i.evaluator ?? this.deployment.evaluator,
      Number(i.expiresAt),
      i.description,
      this.hookFor(i.mode),
      i.providerAgentId,
    ]);
    const rcpt = await this.publicClient.getTransactionReceipt({ hash });
    const [ev] = parseEventLogs({ abi: erc8183Abi, logs: rcpt.logs, eventName: "JobCreated" });
    if (!ev) throw new Error("JobCreated not found");
    return { jobId: ev.args.jobId, hash };
  }

  /** Provider sets the price (ERC-8183: the provider sets the budget). */
  setBudget(jobId: bigint, token: Address, amount: bigint): Promise<Hex> {
    return this.write(this.deployment.core, erc8183Abi as Abi, "setBudget", [jobId, token, amount, "0x"]);
  }

  /**
   * Client funds escrow. Approves the core for exactly the budget if needed.
   *
   * Pass `expected` (the token and budget you agreed to). The core reverts if the job's budget differs, which stops a
   * provider from changing the price between your check and your fund. Without it, the current onchain values are
   * used. Either way this waits briefly for a lagging RPC to show the provider's budget.
   */
  async fund(jobId: bigint, expected?: { token: Address; budget: bigint }): Promise<Hex> {
    const matches = (j: Job) =>
      j.budget > 0n && (!expected || (j.budget === expected.budget && j.paymentToken.toLowerCase() === expected.token.toLowerCase()));
    let job = await this.getJob(jobId);
    for (let i = 0; i < 10 && !matches(job); i++) {
      await new Promise((r) => setTimeout(r, this.retryDelayMs));
      job = await this.getJob(jobId);
    }
    const token = expected?.token ?? job.paymentToken;
    const budget = expected?.budget ?? job.budget;
    if (budget === 0n) throw new Error(`job ${jobId} has no budget yet: the provider must call setBudget first`);
    const owner = this.account().address;
    const allowance = await this.publicClient.readContract({
      address: token,
      abi: erc20Abi,
      functionName: "allowance",
      args: [owner, this.deployment.core],
    });
    if (allowance < budget) {
      await this.write(token, erc20Abi as Abi, "approve", [this.deployment.core, budget]);
    }
    return this.write(this.deployment.core, erc8183Abi as Abi, "fund", [jobId, token, budget, "0x"]);
  }

  submit(jobId: bigint, deliverable: Hex): Promise<Hex> {
    return this.write(this.deployment.core, erc8183Abi as Abi, "submit", [jobId, deliverable, "0x"]);
  }

  /** Direct evaluator path (caller must be the job's evaluator). */
  complete(jobId: bigint, reason: string | Hex = "0x"): Promise<Hex> {
    return this.write(this.deployment.core, erc8183Abi as Abi, "complete", [jobId, toReason(reason), "0x"]);
  }

  reject(jobId: bigint, reason: string | Hex = "0x"): Promise<Hex> {
    return this.write(this.deployment.core, erc8183Abi as Abi, "reject", [jobId, toReason(reason), "0x"]);
  }

  claimRefund(jobId: bigint): Promise<Hex> {
    return this.write(this.deployment.core, erc8183Abi as Abi, "claimRefund", [jobId]);
  }

  async recordExpiry(jobId: bigint): Promise<Hex> {
    const job = await this.getJob(jobId);
    return this.write(job.hook, celoTrustHookAbi as Abi, "recordExpiry", [jobId]);
  }

  /** Validator signs a verdict off-chain (EIP-712). Anyone can relay it with relayVerdict. */
  async signVerdict(i: { jobId: bigint; approve: boolean; reason: string | Hex; deadline: bigint }): Promise<SignedVerdict> {
    const account = this.account();
    const reasonHash = toReason(i.reason);
    const nonce = await this.publicClient.readContract({
      address: this.deployment.evaluator,
      abi: signedVerdictEvaluatorAbi,
      functionName: "nonces",
      args: [i.jobId],
    });
    const signature = await this.walletClient!.signTypedData({
      account,
      domain: {
        name: VERDICT_DOMAIN_NAME,
        version: "1",
        chainId: this.deployment.chainId,
        verifyingContract: this.deployment.evaluator,
      },
      types: {
        Verdict: [
          { name: "core", type: "address" },
          { name: "jobId", type: "uint256" },
          { name: "approve", type: "bool" },
          { name: "reasonHash", type: "bytes32" },
          { name: "nonce", type: "uint256" },
          { name: "deadline", type: "uint256" },
        ],
      },
      primaryType: "Verdict",
      message: { core: this.deployment.core, jobId: i.jobId, approve: i.approve, reasonHash, nonce, deadline: i.deadline },
    });
    return { jobId: i.jobId, approve: i.approve, reasonHash, deadline: i.deadline, validator: account.address, signature };
  }

  relayVerdict(v: SignedVerdict): Promise<Hex> {
    return this.write(this.deployment.evaluator, signedVerdictEvaluatorAbi as Abi, "submitVerdict", [
      v.jobId,
      v.approve,
      v.reasonHash,
      v.deadline,
      v.validator,
      v.signature,
    ]);
  }

  /** Registers an ERC-8004 agent for the connected wallet. Returns the new agentId. */
  async registerAgent(agentURI: string): Promise<{ agentId: bigint; hash: Hex }> {
    const hash = await this.write(this.deployment.identityRegistry, erc8004IdentityExtraAbi as Abi, "register", [agentURI]);
    const rcpt = await this.publicClient.getTransactionReceipt({ hash });
    const [ev] = parseEventLogs({ abi: erc8004IdentityExtraAbi, logs: rcpt.logs, eventName: "Registered" });
    if (!ev) throw new Error("Registered event not found");
    return { agentId: ev.args.agentId, hash };
  }

  /** Replaces the agent URI (registration file) of an ERC-8004 agent the connected wallet owns. */
  async setAgentURI(agentId: bigint, agentURI: string): Promise<Hex> {
    return this.write(this.deployment.identityRegistry, erc8004IdentityExtraAbi as Abi, "setAgentURI", [agentId, agentURI]);
  }

  // ─────────────────────────── reads ───────────────────────────

  async getJob(jobId: bigint): Promise<Job> {
    const j = await this.publicClient.readContract({
      address: this.deployment.core,
      abi: erc8183Abi,
      functionName: "getJob",
      args: [jobId],
    });
    return {
      id: jobId,
      client: j.client,
      status: j.status as JobStatus,
      provider: j.provider,
      expiredAt: BigInt(j.expiredAt),
      evaluator: j.evaluator,
      submittedAt: BigInt(j.submittedAt),
      budget: j.budget,
      hook: j.hook,
      paymentToken: j.paymentToken,
      providerAgentId: j.providerAgentId,
      description: j.description,
      settledAmount: j.settledAmount,
      payoutReceiver: j.payoutReceiver,
    };
  }

  /** Raw ERC-8004 summary restricted to AgentEscrow hooks (never call getSummary with an empty list: it reverts). */
  async getRegistrySummary(agentId: bigint, hooks: Address[] = this.hooks): Promise<{ count: bigint; value: bigint; decimals: number }> {
    const [count, value, decimals] = await this.publicClient.readContract({
      address: this.deployment.reputationRegistry,
      abi: erc8004ReputationAbi,
      functionName: "getSummary",
      args: [agentId, hooks, FEEDBACK_TAG1, FEEDBACK_TAG2],
    });
    return { count: BigInt(count), value: BigInt(value), decimals: Number(decimals) };
  }

  /**
   * eth_getLogs with a retry for load-balanced RPCs (Forno): a range ending at the head reported by one node can be
   * "out of range" on a node that has not seen that block yet (E43). Other errors are thrown at once.
   */
  private async logs(params: object): Promise<Log[]> {
    for (let i = 0; ; i++) {
      try {
        return (await this.publicClient.getLogs(params as never)) as Log[];
      } catch (e) {
        if (i >= this.simulateRetries + 3 || !/out of range|header not found|unknown block/i.test(String((e as Error).message))) throw e;
        await new Promise((r) => setTimeout(r, this.retryDelayMs));
      }
    }
  }

  /** Splits [from, to] into chunks of `logChunk` blocks. */
  private chunks(from: bigint, to: bigint): [bigint, bigint][] {
    const out: [bigint, bigint][] = [];
    for (let a = from; a <= to; a += this.logChunk) out.push([a, a + this.logChunk - 1n > to ? to : a + this.logChunk - 1n]);
    return out;
  }

  /** eth_getLogs over a long range, in `logChunk`-sized requests, `logConcurrency` at a time, in block order. */
  private async getLogsChunked(address: Address | Address[], fromBlock?: bigint, toBlock?: bigint, filter: object = {}): Promise<Log[]> {
    const latest = toBlock ?? (await this.publicClient.getBlockNumber());
    const parts = this.chunks(fromBlock ?? this.deployment.deployedAtBlock, latest);
    const logs: Log[] = [];
    for (let i = 0; i < parts.length; i += this.logConcurrency) {
      const batch = await Promise.all(
        parts.slice(i, i + this.logConcurrency).map(([a, b]) => this.logs({ address, fromBlock: a, toBlock: b, ...filter })),
      );
      for (const l of batch) logs.push(...l);
    }
    return logs;
  }

  /**
   * The block window of a job: from its JobCreated to its JobOutcome (or the chain head if it has no outcome yet).
   * Found with indexed jobId topics, searching backwards from the head, so receipts for recent jobs need few requests.
   */
  async findJobWindow(jobId: bigint): Promise<{ fromBlock: bigint; toBlock: bigint }> {
    const d = this.deployment;
    const head = await this.publicClient.getBlockNumber();
    const parts = this.chunks(d.deployedAtBlock, head).reverse();
    const created = getAbiItem({ abi: erc8183Abi as Abi, name: "JobCreated" });
    let fromBlock: bigint | null = null;
    for (let i = 0; i < parts.length && fromBlock === null; i += this.logConcurrency) {
      const batch = await Promise.all(
        parts.slice(i, i + this.logConcurrency).map(([a, b]) =>
          this.logs({ address: d.core, event: created, args: { jobId }, fromBlock: a, toBlock: b }),
        ),
      );
      const hit = batch.flat()[0];
      if (hit?.blockNumber != null) fromBlock = hit.blockNumber;
    }
    if (fromBlock === null) throw new Error(`job ${jobId}: JobCreated not found on core ${d.core}`);
    const outcomeEv = getAbiItem({ abi: celoTrustHookAbi as Abi, name: "JobOutcome" });
    const fwd = this.chunks(fromBlock, head);
    for (let i = 0; i < fwd.length; i += this.logConcurrency) {
      const batch = await Promise.all(
        fwd.slice(i, i + this.logConcurrency).map(([a, b]) =>
          this.logs({ address: this.hooks, event: outcomeEv, args: { jobId }, fromBlock: a, toBlock: b }),
        ),
      );
      const hit = batch.flat()[0];
      if (hit?.blockNumber != null) return { fromBlock, toBlock: hit.blockNumber };
    }
    return { fromBlock, toBlock: head };
  }

  async getOutcomes(opts: { fromBlock?: bigint; resolveHumans?: boolean } = {}): Promise<OutcomeRecord[]> {
    const d = this.deployment;
    const logs = await this.getLogsChunked([d.core, d.strictHook, d.openHook, d.evaluator], opts.fromBlock);
    const bound = new Map<string, { client: Address; provider: Address; evaluator: Address }>();
    const failed = new Set<string>();
    const validators = new Map<string, Address>();
    const outcomes: OutcomeRecord[] = [];
    const key = (hook: Address, id: bigint) => `${hook.toLowerCase()}:${id}`;

    const hookSet = new Set([d.strictHook.toLowerCase(), d.openHook.toLowerCase()]);
    for (const log of logs) {
      const addr = log.address.toLowerCase();
      if (addr === d.evaluator.toLowerCase()) {
        const ev = tryDecode(signedVerdictEvaluatorAbi as Abi, log);
        if (ev?.eventName === "VerdictRelayed") {
          const a = ev.args as unknown as { jobId: bigint; validator: Address };
          validators.set(a.jobId.toString(), a.validator);
        }
        continue;
      }
      if (!hookSet.has(addr)) continue;
      const ev = tryDecode(celoTrustHookAbi as Abi, log);
      if (!ev) continue;
      const hook = log.address as Address;
      if (ev.eventName === "JobBound") {
        const a = ev.args as unknown as { jobId: bigint; client: Address; provider: Address; evaluator: Address };
        bound.set(key(hook, a.jobId), { client: a.client, provider: a.provider, evaluator: a.evaluator });
      } else if (ev.eventName === "FeedbackFailed") {
        const a = ev.args as unknown as { jobId: bigint };
        failed.add(key(hook, a.jobId));
      } else if (ev.eventName === "JobOutcome") {
        const a = ev.args as unknown as {
          jobId: bigint;
          agentId: bigint;
          terminalStatus: number;
          scored: boolean;
          value: bigint;
          feedbackHash: Hex;
          settledAt: bigint;
        };
        outcomes.push({
          hook,
          jobId: a.jobId,
          agentId: a.agentId,
          terminalStatus: a.terminalStatus as JobStatus,
          scored: a.scored,
          value: BigInt(a.value),
          feedbackHash: a.feedbackHash,
          settledAt: a.settledAt,
          client: zeroAddress,
          provider: zeroAddress,
          evaluator: zeroAddress,
          token: zeroAddress,
          budget: 0n,
          feedbackFailed: false,
          outcomeTx: log.transactionHash as Hex,
        });
      }
    }

    for (const o of outcomes) {
      const k = key(o.hook, o.jobId);
      o.feedbackFailed = failed.has(k);
      const job = await this.getJob(o.jobId);
      const b = bound.get(k);
      o.client = b?.client ?? job.client;
      o.provider = b?.provider ?? job.provider;
      o.evaluator = b?.evaluator ?? job.evaluator;
      o.token = job.paymentToken;
      o.budget = job.budget;
      const v = validators.get(o.jobId.toString());
      if (v && o.evaluator.toLowerCase() === d.evaluator.toLowerCase()) o.validator = v;
    }

    if (opts.resolveHumans !== false && d.selfRegistry !== zeroAddress) {
      const cache = new Map<string, bigint>();
      for (const o of outcomes) {
        const c = o.client.toLowerCase();
        if (!cache.has(c)) cache.set(c, await this.humanOf(o.client));
        const h = cache.get(c)!;
        if (h !== 0n) o.clientHuman = h;
      }
    }
    return outcomes;
  }

  /** Self human nullifier for an address (0 if not a Self-verified agent). */
  async humanOf(account: Address): Promise<bigint> {
    try {
      const id = await this.publicClient.readContract({
        address: this.deployment.selfRegistry,
        abi: selfAgentRegistryAbi,
        functionName: "getAgentId",
        args: [addressToAgentKey(account)],
      });
      if (id === 0n) return 0n;
      return await this.publicClient.readContract({
        address: this.deployment.selfRegistry,
        abi: selfExtraAbi,
        functionName: "getHumanNullifier",
        args: [id],
      });
    } catch {
      return 0n;
    }
  }

  /** Escrow-backed reputation for an ERC-8004 agent, computed from hook events (source of truth, D-006). */
  async getVerifiedReputation(
    agentId: bigint,
    opts: { mode?: HookMode | "both"; outcomes?: OutcomeRecord[] } = {},
  ): Promise<VerifiedReputation & { registry: { count: bigint; value: bigint; decimals: number } }> {
    const all = opts.outcomes ?? (await this.getOutcomes());
    const mode = opts.mode ?? "strict";
    const hooks = mode === "both" ? this.hooks : [this.hookFor(mode)];
    const hookSet = new Set(hooks.map((h) => h.toLowerCase()));
    const mine = all.filter((o) => hookSet.has(o.hook.toLowerCase()));
    const rep = scoreReputation(agentId, mine, all);
    let registry = { count: 0n, value: 0n, decimals: 0 };
    try {
      registry = await this.getRegistrySummary(agentId, hooks);
    } catch {
      /* agent may not exist in this registry */
    }
    return { ...rep, registry };
  }

  /**
   * Providers with escrow history (plus optional extra candidate agentIds), filtered by capability (from the
   * ERC-8004 registration file) and minimum confidence, sorted by confidence then success rate.
   */
  async findProviders(opts: {
    capability?: string;
    minConfidence?: number;
    candidates?: bigint[];
    mode?: HookMode | "both";
    fetchFile?: (uri: string) => Promise<Partial<RegistrationFile>>;
  } = {}): Promise<Array<{ agentId: bigint; tokenURI: string | null; capabilities: string[]; reputation: VerifiedReputation }>> {
    const outcomes = await this.getOutcomes();
    const ids = new Set<bigint>([...(opts.candidates ?? []), ...outcomes.filter((o) => o.agentId !== 0n).map((o) => o.agentId)]);
    const fetchFile = opts.fetchFile ?? fetchRegistrationFile;
    const res = [];
    for (const agentId of ids) {
      const reputation = await this.getVerifiedReputation(agentId, { mode: opts.mode ?? "both", outcomes });
      if (opts.minConfidence !== undefined && reputation.confidence < opts.minConfidence) continue;
      let tokenURI: string | null = null;
      let capabilities: string[] = [];
      try {
        tokenURI = await this.publicClient.readContract({
          address: this.deployment.identityRegistry,
          abi: erc8004IdentityExtraAbi,
          functionName: "tokenURI",
          args: [agentId],
        });
        if (tokenURI) capabilities = capabilitiesOf(await fetchFile(tokenURI));
      } catch {
        /* unreachable registration file */
      }
      if (opts.capability && !capabilities.includes(opts.capability)) continue;
      res.push({ agentId, tokenURI, capabilities, reputation });
    }
    return res.sort((a, b) => b.reputation.confidence - a.reputation.confidence || (b.reputation.successRate ?? 0) - (a.reputation.successRate ?? 0));
  }

  // ─────────────────────────── receipts & verification ───────────────────────────

  /** Builds the deterministic receipt for a terminal job from chain data only. */
  /** Pass `window` (e.g. from an indexer) to skip the search for the job's block range. */
  async buildReceipt(jobId: bigint, window?: { fromBlock: bigint; toBlock: bigint }): Promise<Receipt> {
    const job = await this.getJob(jobId);
    const w = window ?? (await this.findJobWindow(jobId));
    const logs = await this.getLogsChunked([this.deployment.core, job.hook, this.deployment.evaluator], w.fromBlock, w.toBlock);
    let deliverable: Hex = `0x${"0".repeat(64)}`;
    let outcome: { scored: boolean; value: bigint; feedbackHash: Hex; settledAt: bigint; tx: Hex; agentId: bigint } | null = null;
    let validator: Address | null = null;
    for (const log of logs) {
      const a = log.address.toLowerCase();
      if (a === this.deployment.core.toLowerCase()) {
        const ev = tryDecode(erc8183Abi as Abi, log);
        if (ev?.eventName === "JobSubmitted" && (ev.args as unknown as { jobId: bigint }).jobId === jobId) {
          deliverable = (ev.args as unknown as { deliverable: Hex }).deliverable;
        }
      } else if (a === job.hook.toLowerCase()) {
        const ev = tryDecode(celoTrustHookAbi as Abi, log);
        if (ev?.eventName === "JobOutcome" && (ev.args as unknown as { jobId: bigint }).jobId === jobId) {
          const x = ev.args as unknown as { scored: boolean; value: bigint; feedbackHash: Hex; settledAt: bigint; agentId: bigint };
          outcome = { scored: x.scored, value: BigInt(x.value), feedbackHash: x.feedbackHash, settledAt: x.settledAt, tx: log.transactionHash as Hex, agentId: x.agentId };
        }
      } else if (a === this.deployment.evaluator.toLowerCase()) {
        const ev = tryDecode(signedVerdictEvaluatorAbi as Abi, log);
        if (ev?.eventName === "VerdictRelayed" && (ev.args as unknown as { jobId: bigint }).jobId === jobId) {
          validator = (ev.args as unknown as { validator: Address }).validator;
        }
      }
    }
    if (!outcome) throw new Error(`job ${jobId} has no JobOutcome yet (not terminal, or expiry not recorded)`);

    const fields: ReceiptFields = {
      core: this.deployment.core,
      jobId,
      client: job.client,
      provider: job.provider,
      evaluator: job.evaluator,
      token: job.paymentToken,
      budget: job.budget,
      deliverable,
      terminalStatus: job.status,
      settledAt: outcome.settledAt,
    };
    const feedbackTx = outcome.scored ? await this.findFeedbackTx(outcome.tx, outcome.agentId, job.hook, outcome.feedbackHash) : null;
    return {
      version: 1,
      chainId: this.deployment.chainId,
      core: this.deployment.core,
      hook: job.hook,
      jobId: jobId.toString(),
      agentId: outcome.agentId.toString(),
      client: job.client,
      provider: job.provider,
      evaluator: job.evaluator,
      validator,
      token: job.paymentToken,
      budget: job.budget.toString(),
      deliverable,
      terminalStatus: job.status,
      terminalStatusName: JobStatus[job.status],
      settledAt: outcome.settledAt.toString(),
      scored: outcome.scored,
      value: outcome.value.toString(),
      feedbackHash: computeReceiptHash(fields),
      formula: "keccak256(abi.encode(core, jobId, client, provider, evaluator, token, budget, deliverable, terminalStatus, settledAt))",
      txs: { outcome: outcome.tx, feedback: feedbackTx?.tx ?? null },
    };
  }

  /** The hook writes feedback in the same transaction as JobOutcome, so the NewFeedback log is in that receipt. */
  private async findFeedbackTx(outcomeTx: Hex, agentId: bigint, hook: Address, feedbackHash: Hex): Promise<{ tx: Hex; writer: Address } | null> {
    const rcpt = await this.publicClient.getTransactionReceipt({ hash: outcomeTx });
    const logs = parseEventLogs({ abi: erc8004ReputationExtraAbi, logs: rcpt.logs, eventName: "NewFeedback" }).filter(
      (l) => l.address.toLowerCase() === this.deployment.reputationRegistry.toLowerCase(),
    );
    for (const l of logs) {
      const a = l.args as { agentId: bigint; clientAddress: Address; feedbackHash: Hex };
      if (a.agentId === agentId && a.clientAddress.toLowerCase() === hook.toLowerCase() && a.feedbackHash === feedbackHash) {
        return { tx: outcomeTx, writer: a.clientAddress };
      }
    }
    return null;
  }

  /** "Don't trust us. Check." Recomputes the receipt hash from chain data and checks it against the hook and registry. */
  async verifyReceipt(jobId: bigint): Promise<VerifyResult> {
    const checks: VerifyCheck[] = [];
    let receipt: Receipt;
    try {
      receipt = await this.buildReceipt(jobId);
    } catch (e) {
      return { jobId, pass: false, checks: [{ name: "terminal outcome", pass: false, detail: (e as Error).message }] };
    }
    const job = await this.getJob(jobId);
    const isOurHook = this.hooks.some((h) => h.toLowerCase() === job.hook.toLowerCase());
    checks.push({ name: "job uses an AgentEscrow hook", pass: isOurHook, detail: job.hook });

    const rcpt = await this.publicClient.getTransactionReceipt({ hash: receipt.txs.outcome });
    const [outEv] = parseEventLogs({ abi: celoTrustHookAbi, logs: rcpt.logs, eventName: "JobOutcome" }).filter(
      (l) => l.args.jobId === jobId && l.address.toLowerCase() === job.hook.toLowerCase(),
    );
    const onchainHash = outEv?.args.feedbackHash;
    if (receipt.scored || receipt.terminalStatus !== JobStatus.Open) {
      checks.push({
        name: "recomputed hash == hook JobOutcome.feedbackHash",
        pass: !!onchainHash && onchainHash === receipt.feedbackHash,
        detail: `${receipt.feedbackHash} vs ${onchainHash ?? "missing"}`,
      });
    }
    if (receipt.scored) {
      const fb = await this.findFeedbackTx(receipt.txs.outcome, BigInt(receipt.agentId), job.hook, receipt.feedbackHash);
      checks.push({
        name: "ERC-8004 feedback with same hash exists",
        pass: !!fb,
        detail: fb ? fb.tx : "no NewFeedback with this hash (registry write may have failed: see FeedbackFailed)",
      });
      checks.push({
        name: "feedback writer is the hook",
        pass: !!fb && fb.writer.toLowerCase() === job.hook.toLowerCase(),
        detail: fb?.writer ?? "n/a",
      });
    } else {
      checks.push({ name: "outcome not scored (no feedback expected)", pass: true, detail: "see FeedbackSkipped reason in tx" });
    }
    return { jobId, pass: checks.every((c) => c.pass), checks, receipt };
  }
}

// ─────────────────────────── helpers ───────────────────────────

export function addressToAgentKey(a: Address): Hex {
  return `0x${a.slice(2).toLowerCase().padStart(64, "0")}` as Hex;
}

/** bytes32 reason: pass a 0x-prefixed 32-byte hex, or any string (hashed with keccak256). */
export function toReason(reason: string | Hex): Hex {
  if (/^0x[0-9a-fA-F]{64}$/.test(reason)) return reason as Hex;
  if (reason === "0x" || reason === "") return `0x${"0".repeat(64)}`;
  return keccak256(stringToHex(reason));
}

export function deliverableHash(content: string | Uint8Array): Hex {
  return keccak256(typeof content === "string" ? stringToHex(content) : toHex(content));
}

interface DecodedEvent {
  eventName: string;
  args: Record<string, unknown>;
}

function tryDecode(abi: Abi, log: Log): DecodedEvent | null {
  try {
    const ev = decodeEventLog({ abi, data: log.data, topics: log.topics });
    return { eventName: String(ev.eventName), args: (ev.args ?? {}) as unknown as Record<string, unknown> };
  } catch {
    return null;
  }
}

/** Reads an ERC-8004 registration file from a data:, ipfs:// or http(s) URI. */
export async function fetchRegistrationFile(uri: string): Promise<Partial<RegistrationFile>> {
  let url = uri;
  if (uri.startsWith("ipfs://")) url = `https://ipfs.io/ipfs/${uri.slice(7)}`;
  if (uri.startsWith("data:application/json;base64,")) {
    return JSON.parse(Buffer.from(uri.split(",")[1] ?? "", "base64").toString("utf8"));
  }
  const r = await fetch(url, { signal: AbortSignal.timeout(5000) });
  return (await r.json()) as Partial<RegistrationFile>;
}
