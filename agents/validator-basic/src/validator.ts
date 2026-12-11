/**
 * validator-basic: a reference validator agent for the SignedVerdictEvaluator.
 *
 * For every Submitted job whose evaluator is the SignedVerdictEvaluator (on an AgentEscrow hook):
 *  1. fetch the deliverable from the provider (URL convention D-010) and check keccak256 == onchain hash
 *  2. re-read every rate from the Mento oracle and check the snapshot (checkSnapshot)
 *  3. sign an EIP-712 verdict (approve or reject, with a reason) and relay it (anyone may relay)
 *
 * The validator never trusts the provider's server: only the onchain hash and the oracle decide.
 */
import type { Address, Hex } from "viem";
import { JobStatus, deliverableHash, erc8183Abi, type AgentEscrow, type SignedVerdict } from "@agentescrow/sdk";
import {
  DEFAULT_POLICY,
  checkSnapshot,
  deliverableUrl,
  parseRatesRequest,
  quoteEndpointOf,
  registrationOf,
  scanEvents,
  type RateReader,
  type SnapshotPolicy,
} from "@agentescrow/agents-common";

const jobSubmitted = erc8183Abi.find((x) => x.type === "event" && x.name === "JobSubmitted")!;

export interface ValidatorOptions {
  ae: AgentEscrow;
  reader: RateReader;
  policy?: SnapshotPolicy;
  /** Relay the verdict ourselves (default). If false, verdicts are only returned for someone else to relay. */
  relay?: boolean;
  /** Reject after this many failed deliverable fetches (provider not serving its deliverable). */
  maxFetchAttempts?: number;
  verdictTtlSeconds?: number;
  fetchText?: (url: string) => Promise<string>;
  log?: (m: string) => void;
}

export interface VerdictResult {
  jobId: bigint;
  approve: boolean;
  reason: string;
  verdict: SignedVerdict;
  tx?: Hex;
}

export class BasicValidator {
  readonly o: ValidatorOptions;
  private fromBlock: bigint;
  private readonly pending = new Set<bigint>();
  private readonly done = new Set<bigint>();
  private readonly attempts = new Map<bigint, number>();

  constructor(o: ValidatorOptions) {
    this.o = o;
    this.fromBlock = o.ae.deployment.deployedAtBlock;
  }

  private log(m: string) {
    (this.o.log ?? console.log)(`[validator] ${m}`);
  }

  async tick(): Promise<VerdictResult[]> {
    const { ae } = this.o;
    const { logs, toBlock } = await scanEvents(ae.publicClient, { address: ae.deployment.core, event: jobSubmitted as never, fromBlock: this.fromBlock });
    this.fromBlock = toBlock + 1n;
    for (const l of logs) this.pending.add(l.args.jobId as bigint);
    const out: VerdictResult[] = [];
    for (const jobId of this.pending) {
      if (this.done.has(jobId)) continue;
      try {
        const r = await this.evaluate(jobId);
        if (r) {
          out.push(r);
          this.log(`job ${jobId}: ${r.approve ? "APPROVE" : "REJECT"} (${r.reason})${r.tx ? ` tx ${r.tx}` : ""}`);
        }
      } catch (e) {
        this.log(`job ${jobId}: error ${(e as Error).message.split("\n")[0]}`);
      }
    }
    return out;
  }

  /** Decides one job. Returns null if the job is not ours to judge or should be retried later. */
  async evaluate(jobId: bigint): Promise<VerdictResult | null> {
    const { ae } = this.o;
    const d = ae.deployment;
    const job = await ae.getJob(jobId);
    const ourHook = [d.strictHook, d.openHook].some((h) => h.toLowerCase() === job.hook.toLowerCase());
    if (job.status !== JobStatus.Submitted || job.evaluator.toLowerCase() !== d.evaluator.toLowerCase() || !ourHook) {
      this.done.add(jobId);
      return null;
    }
    const onchain = await this.deliverableOf(jobId);
    let body: string;
    try {
      const file = await registrationOf(ae, job.providerAgentId);
      const ep = quoteEndpointOf(file);
      if (!ep) throw new Error("provider has no HTTP agentescrow endpoint");
      body = await (this.o.fetchText ?? defaultFetchText)(deliverableUrl(ep, d.core, jobId));
    } catch (e) {
      const n = (this.attempts.get(jobId) ?? 0) + 1;
      this.attempts.set(jobId, n);
      if (n < (this.o.maxFetchAttempts ?? 5)) {
        this.log(`job ${jobId}: deliverable not available yet (${(e as Error).message}); attempt ${n}`);
        return null;
      }
      return this.decide(jobId, false, "deliverable-unavailable");
    }
    if (deliverableHash(body) !== onchain) return this.decide(jobId, false, "hash-mismatch");
    const check = await checkSnapshot(
      body,
      { chainId: d.chainId, core: d.core, jobId, symbols: parseRatesRequest(job.description) },
      this.o.reader,
      this.o.policy ?? DEFAULT_POLICY,
    );
    return this.decide(jobId, check.ok, check.ok ? "within-tolerance" : check.reasons.join(","));
  }

  private async deliverableOf(jobId: bigint): Promise<Hex> {
    const { ae } = this.o;
    const { logs } = await scanEvents(ae.publicClient, {
      address: ae.deployment.core,
      event: jobSubmitted as never,
      args: { jobId },
      fromBlock: ae.deployment.deployedAtBlock,
    });
    const l = logs.at(-1);
    if (!l) throw new Error("no JobSubmitted event");
    return l.args.deliverable as Hex;
  }

  private async decide(jobId: bigint, approve: boolean, reason: string): Promise<VerdictResult> {
    const { ae } = this.o;
    const now = BigInt(Math.floor(Date.now() / 1000));
    const chainNow = (await ae.publicClient.getBlock()).timestamp;
    const deadline = (chainNow > now ? chainNow : now) + BigInt(this.o.verdictTtlSeconds ?? 3600);
    // The onchain reason is bytes32: a hash of the short reason string. The full reason is in the log above.
    const verdict = await ae.signVerdict({ jobId, approve, reason: `agentescrow/validator-basic:${reason}`, deadline });
    const tx = this.o.relay === false ? undefined : await ae.relayVerdict(verdict);
    this.done.add(jobId);
    return { jobId, approve, reason, verdict, tx };
  }

  get address(): Address {
    return this.o.ae.walletClient!.account!.address;
  }
}

async function defaultFetchText(url: string): Promise<string> {
  const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.text();
}
