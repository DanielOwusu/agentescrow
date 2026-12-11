/**
 * provider-rates: a reference provider agent. It sells Mento FX rate snapshots as AgentEscrow jobs.
 *
 * Loop (`tick`):
 *  - finds ERC-8183 jobs naming this wallet as provider, on an AgentEscrow hook
 *  - Open with no budget and a request it can serve ("rates:EURm,BRLm") -> setBudget(price)
 *  - Funded -> reads the oracle, stores the snapshot, submits keccak256(snapshot bytes)
 *
 * HTTP (`createApp`):
 *  - GET /quote?request=rates:EURm   price + terms (optionally behind an x402 micro-payment)
 *  - GET /deliverables/<core>/<jobId>.json   the exact bytes whose hash was submitted (D-010)
 *  - GET /health
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import express, { type Express, type RequestHandler } from "express";
import type { Address, Hex } from "viem";
import { JobStatus, deliverableHash, erc8183Abi, type AgentEscrow } from "@agentescrow/sdk";
import { buildSnapshot, parseRatesRequest, scanEvents, type RateReader, type RateSnapshot } from "@agentescrow/agents-common";

const jobCreated = erc8183Abi.find((x) => x.type === "event" && x.name === "JobCreated")!;

export interface ProviderOptions {
  ae: AgentEscrow;
  agentId: bigint;
  reader: RateReader;
  /** Price per job in token base units (covers the first rate). */
  price: bigint;
  /** Added for each rate after the first (default 0). */
  pricePerExtraRate?: bigint;
  token: Address;
  /** Where deliverables are kept so they survive restarts. Memory only if unset. */
  dataDir?: string;
  /** Test-only fault injection (used by the demo to produce a job the validator must reject). Never set in production. */
  faultInjection?: (s: RateSnapshot) => RateSnapshot;
  log?: (msg: string) => void;
}

export type ProviderAction = { jobId: bigint; action: "budget" | "submit" | "skip"; detail: string; tx?: Hex };

export class RatesProvider {
  readonly o: ProviderOptions;
  private fromBlock: bigint;
  private readonly jobs = new Set<bigint>();
  private readonly done = new Set<bigint>();
  private readonly deliverables = new Map<string, string>();

  constructor(o: ProviderOptions) {
    this.o = o;
    this.fromBlock = o.ae.deployment.deployedAtBlock;
    if (o.dataDir) mkdirSync(o.dataDir, { recursive: true });
  }

  get address(): Address {
    return this.o.ae.walletClient!.account!.address;
  }

  private log(m: string) {
    (this.o.log ?? console.log)(`[provider] ${m}`);
  }

  private key(jobId: bigint) {
    return `${this.o.ae.deployment.core.toLowerCase()}/${jobId}`;
  }

  deliverable(core: string, jobId: string): string | undefined {
    const k = `${core.toLowerCase()}/${jobId}`;
    const mem = this.deliverables.get(k);
    if (mem || !this.o.dataDir) return mem;
    const f = join(this.o.dataDir, `${k.replace("/", "_")}.json`);
    return existsSync(f) ? readFileSync(f, "utf8") : undefined;
  }

  private store(jobId: bigint, body: string) {
    const k = this.key(jobId);
    this.deliverables.set(k, body);
    if (this.o.dataDir) writeFileSync(join(this.o.dataDir, `${k.replace("/", "_")}.json`), body);
  }

  /** What a request costs: base price plus pricePerExtraRate for every rate after the first. */
  priceFor(symbols: readonly string[]): bigint {
    return this.o.price + (this.o.pricePerExtraRate ?? 0n) * BigInt(Math.max(0, symbols.length - 1));
  }

  quote(request: string) {
    const symbols = parseRatesRequest(request);
    const d = this.o.ae.deployment;
    if (!symbols) return { ok: false as const, error: "Unsupported request. Use e.g. rates:USDm,EURm,BRLm" };
    return {
      ok: true as const,
      agentId: this.o.agentId.toString(),
      provider: this.address,
      request: `rates:${symbols.join(",")}`,
      price: { token: this.o.token, amount: this.priceFor(symbols).toString() },
      escrow: { chainId: d.chainId, core: d.core, hooks: { strict: d.strictHook, open: d.openHook }, evaluator: d.evaluator },
      howToHire:
        "createJob on the core with this provider, providerAgentId, the AgentEscrow hook and description = request. " +
        "The provider then calls setBudget with this price; fund it, and the snapshot is submitted within a minute.",
      deliverable: "JSON schema agentescrow/mento-rates-v1; data source Mento SortedOracles on Celo mainnet.",
    };
  }

  /** One pass over this provider's jobs. Safe to call repeatedly. */
  async tick(): Promise<ProviderAction[]> {
    const { ae } = this.o;
    const d = ae.deployment;
    const { logs, toBlock } = await scanEvents(ae.publicClient, {
      address: d.core,
      event: jobCreated as never,
      args: { provider: this.address },
      fromBlock: this.fromBlock,
    });
    this.fromBlock = toBlock + 1n;
    for (const l of logs) {
      const hook = (l.args.hook as Address).toLowerCase();
      if (hook === d.strictHook.toLowerCase() || hook === d.openHook.toLowerCase()) this.jobs.add(l.args.jobId as bigint);
    }
    const actions: ProviderAction[] = [];
    for (const jobId of this.jobs) {
      if (this.done.has(jobId)) continue;
      try {
        const a = await this.handle(jobId);
        if (a) {
          actions.push(a);
          this.log(`job ${jobId}: ${a.action} ${a.detail}`);
        }
      } catch (e) {
        this.log(`job ${jobId}: error ${(e as Error).message.split("\n")[0]}`);
      }
    }
    return actions;
  }

  private async handle(jobId: bigint): Promise<ProviderAction | null> {
    const { ae } = this.o;
    const job = await ae.getJob(jobId);
    if (job.providerAgentId !== this.o.agentId) {
      this.done.add(jobId);
      return { jobId, action: "skip", detail: `job names agent ${job.providerAgentId}, not ours` };
    }
    const symbols = parseRatesRequest(job.description);
    if (job.status === JobStatus.Open) {
      if (job.budget > 0n) return null; // already priced, waiting for the client to fund
      if (!symbols) {
        this.done.add(jobId);
        return { jobId, action: "skip", detail: `unsupported request "${job.description.slice(0, 60)}"` };
      }
      const price = this.priceFor(symbols);
      const tx = await ae.setBudget(jobId, this.o.token, price);
      return { jobId, action: "budget", detail: `${price} of ${this.o.token}`, tx };
    }
    if (job.status === JobStatus.Funded && symbols) {
      let { snapshot } = await buildSnapshot(this.o.reader, { chainId: ae.deployment.chainId, core: ae.deployment.core, jobId }, symbols);
      if (this.o.faultInjection) snapshot = this.o.faultInjection(snapshot);
      const body = JSON.stringify(snapshot);
      this.store(jobId, body); // store first: the validator may fetch as soon as the tx lands
      const tx = await ae.submit(jobId, deliverableHash(body));
      this.done.add(jobId);
      return { jobId, action: "submit", detail: deliverableHash(body), tx };
    }
    if (job.status >= JobStatus.Submitted) this.done.add(jobId);
    return null;
  }
}

/** Optional x402 gate for /quote: any Express middleware (see x402.ts). */
export function createApp(p: RatesProvider, quoteGate?: RequestHandler): Express {
  const app = express();
  app.get("/health", (_req, res) => {
    res.json({ ok: true, agentId: p.o.agentId.toString(), provider: p.address });
  });
  if (quoteGate) app.use(quoteGate);
  app.get("/quote", (req, res) => {
    const q = p.quote(String(req.query.request ?? "rates:USDm,EURm,BRLm"));
    res.status(q.ok ? 200 : 400).json(q);
  });
  app.get("/deliverables/:core/:file", (req, res) => {
    const m = /^(\d+)\.json$/.exec(req.params.file);
    const body = m ? p.deliverable(req.params.core, m[1]!) : undefined;
    if (!body) {
      res.status(404).json({ error: "not found" });
      return;
    }
    res.type("application/json").send(body); // exact bytes: the validator hashes what it receives
  });
  return app;
}
