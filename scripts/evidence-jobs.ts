/**
 * Evidence jobs: the varied, verifiable job set for the README and the application (gate G3), made by the
 * reference agents. Run it on Sepolia (or a local fork) first; mainnet only with Daniel's approval.
 *
 *   J1 completed   honest provider, 1 rate (0.15), validator signs, a separate relayer submits the verdict
 *   J2 completed   honest provider, 3 rates (0.25), validator signs and relays
 *   J3 rejected    STAGED: a provider run with a deliberately skewed rate; the validator catches it
 *   J4 expired     STAGED: a provider prices the job, then goes offline; refund + recordExpiry (fault: provider)
 *   S1 (optional)  --strict-revert: fund a STRICT job between parties with no Self proof and record the revert
 *
 * Staged jobs are labelled as staged in the output and must be described that way in docs/evidence.md.
 *
 *   npx tsx scripts/evidence-jobs.ts --deployment <json> --rpc http://127.0.0.1:8546 --local
 *   npx tsx scripts/evidence-jobs.ts --deployment contracts/deployments/11142220.json        (keys from .env)
 *   AGENTESCROW_MAINNET_OK=1 npx tsx scripts/evidence-jobs.ts --deployment contracts/deployments/42220.json \
 *     --i-have-daniels-approval    (needs AE_* keys and https PROVIDER_URL / FAULTY_PROVIDER_URL, see below)
 *
 * Keys: AE_BUYER_PK, AE_PROVIDER_PK, AE_FAULTY_PROVIDER_PK, AE_OFFLINE_PROVIDER_PK, AE_VALIDATOR_PK, AE_RELAYER_PK.
 * On Sepolia the SEPOLIA_* names from scripts/gen-testnet-keys.mjs are used.
 * Provider endpoints: PROVIDER_URL and FAULTY_PROVIDER_URL are the public origins written into the ERC-8004
 * registration files. They must reach this process on PROVIDER_PORT (8811) and FAULTY_PROVIDER_PORT (8812),
 * which is where the deliverables are served. Defaults: http://127.0.0.1:<port>. Mainnet requires https.
 * Existing agents: set PROVIDER_AGENT_ID / FAULTY_PROVIDER_AGENT_ID / OFFLINE_PROVIDER_AGENT_ID to skip registration.
 * Resuming an interrupted run: --resume-j4 <jobId> reuses a funded J4 instead of creating one, and
 * --resume-j1 <jobId> records an already completed J1 from chain data instead of running it again.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createWalletClient, http, parseAbi, type AbiEvent, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { JobStatus, buildRegistrationFile } from "../packages/sdk/src/index.js";
import { agentContext, chainRateReader, mainnetDataClient, scanEvents, sleep, type AgentContext } from "../agents/common/src/index.js";
import { RatesProvider, createApp } from "../agents/provider-rates/src/provider.js";
import { BasicValidator } from "../agents/validator-basic/src/validator.js";
import { hire } from "../agents/buyer-treasury/src/buyer.js";

const argv = process.argv.slice(2);
const arg = (k: string) => (argv.includes(`--${k}`) ? argv[argv.indexOf(`--${k}`) + 1] : undefined);
const LOCAL = argv.includes("--local");
const depPath = arg("deployment") ?? "contracts/deployments/11142220.json";
const rpc = arg("rpc");
const dep = JSON.parse(readFileSync(depPath, "utf8")) as { chainId: number; tokens: Address[] };
const MAINNET = dep.chainId === 42220;
if (MAINNET && !argv.includes("--i-have-daniels-approval")) fail("Mainnet needs --i-have-daniels-approval (and AGENTESCROW_MAINNET_OK=1).");
if (MAINNET && LOCAL) fail("--local is for anvil forks of Celo Sepolia");

function fail(m: string): never {
  console.error(m);
  process.exit(2);
}
const ANVIL_ADMIN = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as const; // public anvil test key
const SEPOLIA_NAME: Record<string, string> = {
  BUYER: "SEPOLIA_BUYER_PK",
  PROVIDER: "SEPOLIA_PROVIDER_PK",
  FAULTY_PROVIDER: "SEPOLIA_FAULTY_PROVIDER_PK",
  OFFLINE_PROVIDER: "SEPOLIA_OFFLINE_PROVIDER_PK",
  VALIDATOR: "SEPOLIA_VALIDATOR_PK",
  RELAYER: "SEPOLIA_RELAYER_PK",
};
const key = (role: string): Hex => {
  if (LOCAL) return generatePrivateKey();
  const v = process.env[`AE_${role}_PK`] ?? (MAINNET ? undefined : process.env[SEPOLIA_NAME[role]!]);
  return (v as Hex | undefined) ?? fail(`AE_${role}_PK${MAINNET ? "" : ` or ${SEPOLIA_NAME[role]}`} not set`);
};
const ctxFor = (role: string) => agentContext({ deploymentPath: depPath, rpc, privateKey: key(role), tokenNames: MAINNET ? ["USDC", "USDT"] : ["tUSDC"] });

const buyer = ctxFor("BUYER");
const honest = ctxFor("PROVIDER");
const faulty = ctxFor("FAULTY_PROVIDER");
const offline = ctxFor("OFFLINE_PROVIDER");
const validatorCtx = ctxFor("VALIDATOR");
const relayer = ctxFor("RELAYER");
const pc = buyer.publicClient;
const token = (MAINNET ? buyer.deployment.tokens.USDC : dep.tokens[0]) as Address;
const explorer = MAINNET ? "https://celo.blockscout.com" : "https://celo-sepolia.blockscout.com";

type Row = { id: string; jobId?: string; outcome: string; staged: boolean; budget?: string; txs: Record<string, Hex>; note: string };
const rows: Row[] = [];
let failures = 0;
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
  if (!ok) failures++;
};

type Window = { fromBlock: bigint; toBlock: bigint };

/** Last tx emitting `eventName` for this job, searched only inside the job's block window, in RPC-sized chunks. */
async function txOf(eventName: string, jobId: bigint, address: Address, window?: Window): Promise<Hex | undefined> {
  const abis: Record<string, string> = {
    JobCreated: "event JobCreated(uint256 indexed jobId, address indexed client, address indexed provider, address evaluator, uint48 expiredAt, address hook)",
    JobFunded: "event JobFunded(uint256 indexed jobId, address indexed client, uint256 amount)",
    JobSubmitted: "event JobSubmitted(uint256 indexed jobId, address indexed provider, bytes32 deliverable)",
    JobCompleted: "event JobCompleted(uint256 indexed jobId, address indexed evaluator, bytes32 reason)",
    JobRejected: "event JobRejected(uint256 indexed jobId, address indexed rejector, bytes32 reason)",
    JobExpired: "event JobExpired(uint256 indexed jobId)",
  };
  const w = window ?? (await buyer.ae.findJobWindow(jobId));
  const event = parseAbi([abis[eventName]!])[0] as AbiEvent;
  const { logs } = await scanEvents(pc, { address, event, args: { jobId }, fromBlock: w.fromBlock, toBlock: w.toBlock });
  return logs.at(-1)?.transactionHash;
}

async function lifecycle(jobId: bigint) {
  const core = buyer.deployment.core;
  const out: Record<string, Hex> = {};
  const w = await buyer.ae.findJobWindow(jobId);
  for (const e of ["JobCreated", "JobFunded", "JobSubmitted", "JobCompleted", "JobRejected", "JobExpired"]) {
    const h = await txOf(e, jobId, core, w);
    if (h) out[e.replace("Job", "").toLowerCase()] = h;
  }
  return out;
}

async function setup() {
  if (LOCAL) {
    for (const c of [buyer, honest, faulty, offline, validatorCtx, relayer]) {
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
  if (!MAINNET) {
    const mh = await relayer.ae.walletClient!.writeContract({
      address: token,
      abi: parseAbi(["function mint(address to, uint256 amount)"]),
      functionName: "mint",
      args: [buyer.address, 5_000_000n],
      chain: buyer.chain,
      account: relayer.ae.walletClient!.account!,
    });
    await pc.waitForTransactionReceipt({ hash: mh });
  }
  const isVal = await pc.readContract({
    address: buyer.deployment.evaluator,
    abi: parseAbi(["function isValidator(address) view returns (bool)"]),
    functionName: "isValidator",
    args: [validatorCtx.address],
  });
  if (!isVal) fail(`validator ${validatorCtx.address} is not authorised on the evaluator (Safe batch: setValidator)`);
  const bal = await pc.readContract({ address: token, abi: parseAbi(["function balanceOf(address) view returns (uint256)"]), functionName: "balanceOf", args: [buyer.address] });
  if (bal < 1_000_000n) fail(`buyer ${buyer.address} holds ${bal} of ${token}; needs at least 1.00`);
}

async function agentFor(c: AgentContext, envId: string, envUrl: string, port: number, name: string, desc: string): Promise<bigint> {
  if (process.env[envId]) return BigInt(process.env[envId]!);
  const origin = process.env[envUrl] ?? `http://127.0.0.1:${port}`;
  if (MAINNET && !origin.startsWith("https://")) fail(`${envUrl} must be a public https origin on mainnet`);
  const file = buildRegistrationFile({
    name,
    description: desc,
    chainId: c.deployment.chainId,
    identityRegistry: c.deployment.identityRegistry,
    agentEscrow: { core: c.deployment.core, hook: c.deployment.openHook, capabilities: ["rates"], quoteEndpoint: `${origin}/quote` },
  });
  const { agentId, hash } = await c.ae.registerAgent(`data:application/json;base64,${Buffer.from(JSON.stringify(file)).toString("base64")}`);
  rows.push({ id: `REG-${name}`, outcome: "registered", staged: false, txs: { register: hash }, note: `ERC-8004 agent ${agentId}` });
  return agentId;
}

async function main() {
  console.log(`evidence jobs on chain ${dep.chainId}${LOCAL ? " (local fork)" : ""}; data source: Celo mainnet Mento oracle`);
  await setup();
  const reader = chainRateReader(mainnetDataClient());
  const log = (m: string) => console.log(`    ${m}`);
  const pPort = Number(process.env.PROVIDER_PORT ?? 8811);
  const fPort = Number(process.env.FAULTY_PROVIDER_PORT ?? 8812);

  const honestId = await agentFor(honest, "PROVIDER_AGENT_ID", "PROVIDER_URL", pPort, "agentescrow-provider-rates", "Reference AgentEscrow provider: Mento FX rate snapshots");
  const faultyId = await agentFor(faulty, "FAULTY_PROVIDER_AGENT_ID", "FAULTY_PROVIDER_URL", fPort, "agentescrow-staged-faulty-provider", "STAGED test provider: deliberately skews one rate so the reject path is exercised");
  const offlineId = await agentFor(offline, "OFFLINE_PROVIDER_AGENT_ID", "OFFLINE_PROVIDER_URL", 8813, "agentescrow-staged-offline-provider", "STAGED test provider: prices a job and never delivers, to exercise expiry");
  console.log(`  agents: honest ${honestId}, staged-faulty ${faultyId}, staged-offline ${offlineId}`);

  const pHonest = new RatesProvider({ ae: honest.ae, agentId: honestId, reader, price: 150_000n, pricePerExtraRate: 50_000n, token, log });
  const pFaulty = new RatesProvider({
    ae: faulty.ae,
    agentId: faultyId,
    reader,
    price: 120_000n,
    token,
    log,
    faultInjection: (s) => {
      const r = s.rates[0]!;
      r.numerator = ((BigInt(r.numerator) * 105n) / 100n).toString(); // STAGED: +5% on the first rate
      return s;
    },
  });
  const servers = [createApp(pHonest).listen(pPort), createApp(pFaulty).listen(fPort)];

  // J1 needs a third-party relayer, so this validator only signs; J2 onwards it relays itself.
  const signOnly = new BasicValidator({ ae: validatorCtx.ae, reader, relay: false, log });
  const validator = new BasicValidator({ ae: validatorCtx.ae, reader, log });
  let mode: "sign" | "relay" = "sign";
  let running = true;
  const signed: Awaited<ReturnType<BasicValidator["tick"]>> = [];
  const loop = (async () => {
    while (running) {
      for (const t of [() => pHonest.tick(), () => pFaulty.tick()]) await t().catch((e) => log(`tick error: ${e.message}`));
      if (mode === "sign") signed.push(...(await signOnly.tick().catch(() => [])));
      else await validator.tick().catch((e) => log(`validator error: ${e.message}`));
      await sleep(LOCAL ? 1000 : 3000);
    }
  })();
  const base = { ae: buyer.ae, maxBudget: 300_000n, tokens: [token], mode: "open" as const, pollMs: LOCAL ? 1000 : 3000, timeoutMs: LOCAL ? 180_000 : 600_000, log };

  // J4 first on live chains: its expiry has to elapse in real time (core minimum is now + 5 minutes).
  console.log("\n[J4 staged] offline provider: priced, funded, never delivered");
  let j4: { jobId: bigint };
  let j4exp: bigint;
  if (arg("resume-j4")) {
    j4 = { jobId: BigInt(arg("resume-j4")!) };
    const j = await buyer.ae.getJob(j4.jobId);
    if (j.status !== JobStatus.Funded || j.provider.toLowerCase() !== offline.address.toLowerCase()) fail(`--resume-j4 ${j4.jobId}: not a funded job of the offline provider`);
    j4exp = j.expiredAt;
    log(`resuming job ${j4.jobId} (expires at ${j4exp})`);
  } else {
    j4exp = (await pc.getBlock()).timestamp + 330n;
    j4 = await buyer.ae.createJob({ provider: offline.address, providerAgentId: offlineId, expiresAt: j4exp, description: "rates:EURm", mode: "open" });
    await offline.ae.setBudget(j4.jobId, token, 130_000n);
    await buyer.ae.fund(j4.jobId, { token, budget: 130_000n });
  }

  console.log("\n[J1] honest provider, 1 rate, verdict relayed by a third party");
  if (arg("resume-j1")) {
    const id = BigInt(arg("resume-j1")!);
    const j = await buyer.ae.getJob(id);
    const w = await buyer.ae.findJobWindow(id);
    const relayEv = parseAbi(["event VerdictRelayed(uint256 indexed jobId, address indexed validator, bool approve, bytes32 reasonHash, address relayer)"])[0] as AbiEvent;
    const { logs } = await scanEvents(pc, { address: buyer.deployment.evaluator, event: relayEv, args: { jobId: id }, fromBlock: w.fromBlock, toBlock: w.toBlock });
    const relay = logs.at(-1);
    if (!relay) fail(`--resume-j1 ${id}: no relayed verdict found`);
    log(`resuming completed job ${id}`);
    check("J1 completed", j.status === JobStatus.Completed, `job ${id}`);
    check("J1 verdict relayed by a wallet that is not the validator", String(relay.args.relayer).toLowerCase() !== String(relay.args.validator).toLowerCase(), String(relay.args.relayer));
    check("J1 receipt verifies", (await buyer.ae.verifyReceipt(id)).pass);
    rows.push({ id: "J1", jobId: id.toString(), outcome: "completed", staged: false, budget: j.budget.toString(), txs: { ...(await lifecycle(id)), relay: relay.transactionHash }, note: "1 rate; validator-signed verdict relayed by a third party" });
    mode = "relay";
  } else {
  const j1 = hire({ ...base, symbols: ["EURm"], agentId: honestId });
  // wait for the signed verdict, then relay it from a different wallet
  for (let i = 0; i < 200 && !signed.some((v) => v.approve); i++) await sleep(1000);
  const v1 = signed.find((v) => v.approve);
  if (!v1) fail("validator never signed job J1");
  const relayTx = await relayer.ae.relayVerdict(v1.verdict);
  mode = "relay"; // only after J1 is settled, so the relaying validator never races the third-party relay
  const r1 = await j1;
  check("J1 completed", r1.status === JobStatus.Completed, `job ${r1.jobId}`);
  check("J1 verdict relayed by a wallet that is not the validator", relayer.address !== validatorCtx.address, relayer.address);
  check("J1 receipt verifies", r1.verified);
  rows.push({ id: "J1", jobId: r1.jobId.toString(), outcome: "completed", staged: false, budget: r1.budget.toString(), txs: { ...(await lifecycle(r1.jobId)), relay: relayTx }, note: "1 rate; validator-signed verdict relayed by a third party" });
  }

  console.log("\n[J2] honest provider, 3 rates");
  const r2 = await hire({ ...base, symbols: ["USDm", "EURm", "BRLm"], agentId: honestId });
  check("J2 completed", r2.status === JobStatus.Completed, `job ${r2.jobId}`);
  check("J2 priced per rate (0.25)", r2.budget === 250_000n, `${r2.budget}`);
  check("J2 receipt verifies", r2.verified);
  rows.push({ id: "J2", jobId: r2.jobId.toString(), outcome: "completed", staged: false, budget: r2.budget.toString(), txs: await lifecycle(r2.jobId), note: "3 rates, priced per rate" });

  console.log("\n[J3 staged] faulty provider");
  const r3 = await hire({ ...base, symbols: ["BRLm"], agentId: faultyId });
  check("J3 rejected", r3.status === JobStatus.Rejected, `job ${r3.jobId}`);
  check("J3 receipt verifies", r3.verified);
  rows.push({ id: "J3", jobId: r3.jobId.toString(), outcome: "rejected", staged: true, budget: r3.budget.toString(), txs: await lifecycle(r3.jobId), note: "STAGED: provider skewed a rate by 5%; validator rejected (mismatch); buyer refunded" });

  running = false;
  await loop;

  console.log("\n[J4 staged] waiting for expiry");
  if (LOCAL) {
    await pc.request({ method: "evm_increaseTime" as never, params: [400] as never });
    await pc.request({ method: "evm_mine" as never, params: [] as never });
  }
  while ((await pc.getBlock()).timestamp < j4exp) await sleep(5000);
  const refundTx = await buyer.ae.claimRefund(j4.jobId);
  const expiryTx = await relayer.ae.recordExpiry(j4.jobId);
  check("J4 expired and refunded", (await buyer.ae.getJob(j4.jobId)).status === JobStatus.Expired, `job ${j4.jobId}`);
  const offRep = await buyer.ae.getVerifiedReputation(offlineId, { mode: "open" });
  check("J4 counted as a provider failure (expired while Funded, D-008)", offRep.jobs === 1 && offRep.failures === 1, `jobs ${offRep.jobs}, failures ${offRep.failures}`);
  rows.push({ id: "J4", jobId: j4.jobId.toString(), outcome: "expired", staged: true, budget: "130000", txs: { ...(await lifecycle(j4.jobId)), claimRefund: refundTx, recordExpiry: expiryTx }, note: "STAGED: provider priced the job and never delivered; failure feedback (value 0) written by recordExpiry" });

  if (argv.includes("--strict-revert")) {
    console.log("\n[S1] STRICT hook: fund without Self proofs must revert (recorded onchain)");
    const exp = (await pc.getBlock()).timestamp + 3600n;
    const s1 = await buyer.ae.createJob({ provider: honest.address, providerAgentId: honestId, expiresAt: exp, description: "rates:EURm", mode: "strict" });
    await honest.ae.setBudget(s1.jobId, token, 150_000n);
    const approve = await buyer.ae.walletClient!.writeContract({
      address: token,
      abi: parseAbi(["function approve(address,uint256) returns (bool)"]),
      functionName: "approve",
      args: [buyer.deployment.core, 150_000n],
      chain: buyer.chain,
      account: buyer.ae.walletClient!.account!,
    });
    await pc.waitForTransactionReceipt({ hash: approve });
    // Explicit gas skips estimation, so the reverting call is mined and stays visible on the explorer.
    const h = await buyer.ae.walletClient!.writeContract({
      address: buyer.deployment.core,
      abi: parseAbi(["function fund(uint256 jobId, address token, uint256 amount, bytes optParams)"]),
      functionName: "fund",
      args: [s1.jobId, token, 150_000n, "0x"],
      gas: 400_000n,
      chain: buyer.chain,
      account: buyer.ae.walletClient!.account!,
    });
    const rc = await pc.waitForTransactionReceipt({ hash: h });
    check("S1 fund reverted onchain (STRICT requires Self-verified distinct humans)", rc.status === "reverted", h);
    rows.push({ id: "S1", jobId: s1.jobId.toString(), outcome: "fund-reverted", staged: true, txs: { create: (await txOf("JobCreated", s1.jobId, buyer.deployment.core))!, revertedFund: h }, note: "STRICT gate: parties without Self Agent ID proofs cannot fund" });
  }

  for (const s of servers) s.close();
  mkdirSync("docs/evidence-runs", { recursive: true });
  const file = `docs/evidence-runs/${dep.chainId}${LOCAL ? "-local" : ""}-${new Date().toISOString().slice(0, 19).replace(/:/g, "")}.json`;
  writeFileSync(file, JSON.stringify({ chainId: dep.chainId, local: LOCAL, deployment: buyer.deployment, rows }, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2) + "\n");
  console.log(`\nwritten ${file}\n\nMarkdown for docs/evidence.md:\n`);
  console.log("| Ref | Job | Outcome | Budget (USDC) | Transactions | Note |\n|---|---|---|---|---|---|");
  for (const r of rows) {
    const links = Object.entries(r.txs).map(([k, h]) => (LOCAL ? `${k} \`${h.slice(0, 10)}…\`` : `[${k}](${explorer}/tx/${h})`)).join(", ");
    console.log(`| ${r.id} | ${r.jobId ?? ""} | ${r.outcome}${r.staged ? " (staged)" : ""} | ${r.budget ? (Number(r.budget) / 1e6).toFixed(2) : ""} | ${links} | ${r.note} |`);
  }
  console.log(failures === 0 ? "\nEVIDENCE JOBS OK" : `\nEVIDENCE JOBS: ${failures} check(s) failed`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
