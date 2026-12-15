/**
 * Reference-agent demo: buyer-treasury hires provider-rates twice, validator-basic judges both.
 *   job A: honest provider            -> validator re-reads the Mento oracle -> APPROVE -> Completed, feedback written
 *   job B: faulty provider (test-only fault injection skews one rate) -> REJECT -> Rejected, buyer refunded
 * Also checks: the x402 gate on /quote answers 402 with the right price (real Celo Sepolia facilitator),
 * and every agent transaction carries the ERC-8021 "agentescrow" attribution tag.
 *
 *   npx tsx scripts/agents-demo.ts --deployment <json> --rpc http://127.0.0.1:8546 --local   (anvil fork)
 *   npx tsx scripts/agents-demo.ts --deployment contracts/deployments/11142220.json            (live Sepolia, keys from .env)
 */
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import { createWalletClient, http, parseAbi, type AbiEvent, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { JobStatus, buildRegistrationFile } from "../packages/sdk/src/index.js";
import { agentContext, attributionOf, chainRateReader, mainnetDataClient, scanEvents, sleep, type AgentContext } from "../agents/common/src/index.js";
import { RatesProvider, createApp } from "../agents/provider-rates/src/provider.js";
import { x402QuoteGate } from "../agents/provider-rates/src/x402.js";
import { BasicValidator } from "../agents/validator-basic/src/validator.js";
import { hire } from "../agents/buyer-treasury/src/buyer.js";

const argv = process.argv.slice(2);
const arg = (k: string) => (argv.includes(`--${k}`) ? argv[argv.indexOf(`--${k}`) + 1] : undefined);
const LOCAL = argv.includes("--local");
const depPath = arg("deployment") ?? "contracts/deployments/11142220.json";
const rpc = arg("rpc");
const dep = JSON.parse(readFileSync(depPath, "utf8")) as { chainId: number; tokens: Address[] };
if (dep.chainId === 42220) throw new Error("The demo uses test-only fault injection and never runs on mainnet.");

const ANVIL_ADMIN = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as const; // public anvil test key
const key = (env: string): Hex => (LOCAL ? generatePrivateKey() : ((process.env[env] as Hex | undefined) ?? fail(`${env} not set`)));
function fail(m: string): never {
  throw new Error(m);
}
const ctxFor = (pk: Hex) => agentContext({ deploymentPath: depPath, rpc, privateKey: pk, tokenNames: ["tUSDC"] });

const buyer = ctxFor(key("SEPOLIA_BUYER_PK"));
const honest = ctxFor(key("SEPOLIA_PROVIDER_PK"));
const faulty = ctxFor(key("SEPOLIA_DEPLOYER_PK"));
const validatorCtx = ctxFor(key("SEPOLIA_VALIDATOR_PK"));
const pc = buyer.publicClient;
const token = dep.tokens[0]!;

let failures = 0;
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
  if (!ok) failures++;
};
const servers: Server[] = [];
const listen = (app: ReturnType<typeof createApp>, port: number) =>
  new Promise<void>((r) => {
    servers.push(app.listen(port, "127.0.0.1", () => r()));
  });

async function setup() {
  if (LOCAL) {
    for (const c of [buyer, honest, faulty, validatorCtx]) {
      await pc.request({ method: "anvil_setBalance" as never, params: [c.address, "0x56BC75E2D63100000"] as never });
    }
    const admin = createWalletClient({ chain: buyer.chain, transport: http(rpc), account: privateKeyToAccount(ANVIL_ADMIN) });
    const h = await admin.writeContract({
      address: buyer.deployment.evaluator,
      abi: parseAbi(["function setValidator(address validator, bool authorized)"]),
      functionName: "setValidator",
      args: [validatorCtx.address, true],
    });
    await pc.waitForTransactionReceipt({ hash: h });
  }
  const mh = await faulty.ae.walletClient!.writeContract({
    address: token,
    abi: parseAbi(["function mint(address to, uint256 amount)"]),
    functionName: "mint",
    args: [buyer.address, 10_000_000n],
    chain: buyer.chain,
    account: faulty.ae.walletClient!.account!,
  });
  await pc.waitForTransactionReceipt({ hash: mh });
}

async function registerProvider(c: AgentContext, port: number, name: string): Promise<bigint> {
  const file = buildRegistrationFile({
    name,
    description: "AgentEscrow reference provider (demo): Mento FX rate snapshots",
    chainId: c.deployment.chainId,
    identityRegistry: c.deployment.identityRegistry,
    agentEscrow: { core: c.deployment.core, hook: c.deployment.openHook, capabilities: ["rates"], quoteEndpoint: `http://127.0.0.1:${port}/quote` },
  });
  const { agentId } = await c.ae.registerAgent(`data:application/json;base64,${Buffer.from(JSON.stringify(file)).toString("base64")}`);
  return agentId;
}

async function main() {
  console.log(`agents demo on chain ${dep.chainId}${LOCAL ? " (local fork)" : ""}; oracle data from Celo mainnet`);
  await setup();
  const reader = chainRateReader(mainnetDataClient());
  const quiet = (p: string) => (m: string) => console.log(`    ${p}${m}`);

  const honestId = await registerProvider(honest, 8811, "demo-provider-honest");
  const faultyId = await registerProvider(faulty, 8812, "demo-provider-faulty");
  console.log(`  providers: honest agent ${honestId}, faulty agent ${faultyId}`);

  const pHonest = new RatesProvider({ ae: honest.ae, agentId: honestId, reader, price: 150_000n, token, log: quiet("") });
  const pFaulty = new RatesProvider({
    ae: faulty.ae,
    agentId: faultyId,
    reader,
    price: 120_000n,
    token,
    log: quiet(""),
    // TEST-ONLY: skews the first rate by ~5% so the validator has something real to catch.
    faultInjection: (s) => {
      const r = s.rates[0]!;
      r.numerator = ((BigInt(r.numerator) * 105n) / 100n).toString();
      return s;
    },
  });
  await listen(createApp(pHonest), 8811);
  await listen(createApp(pFaulty), 8812);
  const validator = new BasicValidator({ ae: validatorCtx.ae, reader, log: quiet("") });

  let running = true;
  const loop = (async () => {
    while (running) {
      for (const t of [() => pHonest.tick(), () => pFaulty.tick(), () => validator.tick()]) await t().catch((e) => console.log(`    tick error: ${e.message}`));
      await sleep(1000);
    }
  })();

  const base = { ae: buyer.ae, symbols: ["EURm", "BRLm"] as const, maxBudget: 200_000n, tokens: [token], mode: "open" as const, pollMs: 1000, timeoutMs: 180_000, log: quiet("") };

  console.log("\n[job A] buyer hires the honest provider");
  const a = await hire({ ...base, symbols: [...base.symbols], agentId: honestId });
  check("job A completed", a.status === JobStatus.Completed, `jobId ${a.jobId}`);
  check("job A receipt verifies", a.verified);
  check("job A escrowed the provider's quoted price (above minFeedbackBudget, so it is scored)", a.budget === 150_000n);

  console.log("\n[job B] buyer hires the faulty provider");
  const b = await hire({ ...base, symbols: [...base.symbols], agentId: faultyId });
  check("job B rejected by validator", b.status === JobStatus.Rejected, `jobId ${b.jobId}`);
  check("job B receipt verifies", b.verified);

  running = false;
  await loop;

  console.log("\n[reputation] escrow-backed, OPEN hook");
  const rh = await buyer.ae.getVerifiedReputation(honestId, { mode: "open" });
  check("honest provider: 1 scored job, success rate 1", rh.jobs === 1 && rh.successRate === 1, `confidence ${rh.confidence}`);
  const rf = await buyer.ae.getVerifiedReputation(faultyId, { mode: "open" });
  check("faulty provider: OPEN-mode rejection writes no negative score (D-009), and no success either", rf.jobs === 0 && rf.successes === 0);

  console.log("\n[attribution] ERC-8021 tag on agent transactions");
  const w = await buyer.ae.findJobWindow(a.jobId);
  const { logs: created } = await scanEvents(pc, {
    address: buyer.deployment.core,
    event: parseAbi(["event JobCreated(uint256 indexed jobId, address indexed client, address indexed provider, address evaluator, uint48 expiredAt, address hook)"])[0] as AbiEvent,
    args: { jobId: a.jobId },
    fromBlock: w.fromBlock,
    toBlock: w.toBlock,
  });
  const tx = await pc.getTransaction({ hash: created[0]!.transactionHash });
  const codes = attributionOf(tx.input);
  check("createJob calldata carries the agentescrow attribution code", !!codes?.includes("agentescrow"), JSON.stringify(codes));

  console.log("\n[x402] /quote behind the Celo Sepolia facilitator");
  try {
    const gate = x402QuoteGate({ chainId: 11142220, payTo: honest.address, amount: "1000" });
    await listen(createApp(pHonest, gate), 8813);
    const r = await fetch("http://127.0.0.1:8813/quote?request=rates:EURm");
    const hdr = r.headers.get("payment-required");
    const req = hdr ? JSON.parse(Buffer.from(hdr, "base64").toString("utf8")) : null;
    const acc = req?.accepts?.[0];
    check("unpaid /quote answers 402 with PAYMENT-REQUIRED", r.status === 402 && !!acc, `HTTP ${r.status}`);
    check(
      "price is 1000 base units of Celo Sepolia USDC, paid to the provider",
      acc?.amount === "1000" && acc?.asset?.toLowerCase() === "0x01c5c0122039549ad1493b8220cabedd739bc44e" && acc?.payTo?.toLowerCase() === honest.address.toLowerCase(),
      JSON.stringify({ network: acc?.network, amount: acc?.amount, asset: acc?.asset }),
    );
    const h = await fetch("http://127.0.0.1:8813/health");
    check("free routes stay free", h.status === 200);
  } catch (e) {
    check("x402 gate starts (needs network access to api.x402.sepolia.celo.org)", false, (e as Error).message);
  }

  for (const s of servers) s.close();
  console.log(failures === 0 ? "\nAGENTS DEMO OK" : `\nAGENTS DEMO: ${failures} check(s) failed`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
