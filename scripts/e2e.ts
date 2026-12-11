/**
 * End-to-end: register provider agent -> create job -> budget -> fund -> submit -> signed verdict relayed by a
 * third party -> settlement -> escrow-backed ERC-8004 feedback -> independent verification. Plus a rejection,
 * an expiry (local only) and a STRICT-mode guard check.
 *
 * Usage:
 *   pnpm e2e --deployment contracts/deployments/11142220.json --rpc <url>            (real Celo Sepolia; keys from .env)
 *   pnpm e2e --deployment contracts/deployments/11142220.json --rpc http://127.0.0.1:8546 --local
 *        (anvil fork; uses anvil's public test keys and can warp time)
 *
 * Mainnet requires the explicit --i-have-daniels-approval flag: mainnet actions are approved by the project owner.
 */
import { readFileSync } from "node:fs";
import {
  createPublicClient,
  createWalletClient,
  http,
  parseAbi,
  type Address,
  type Chain,
  type Hex,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { celo, celoSepolia } from "viem/chains";
import { AgentEscrow, deliverableHash, deploymentFromJson, JobStatus } from "../packages/sdk/src/index.js";

const args = process.argv.slice(2);
const arg = (k: string) => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const LOCAL = args.includes("--local");
const depPath = arg("deployment") ?? "contracts/deployments/11142220.json";
const dep = deploymentFromJson(JSON.parse(readFileSync(depPath, "utf8")), ["tUSDC"]);
if (dep.chainId === 42220 && !args.includes("--i-have-daniels-approval")) {
  throw new Error("Refusing to run on mainnet without --i-have-daniels-approval");
}
const chain: Chain = dep.chainId === 42220 ? celo : celoSepolia;
const rpc = arg("rpc") ?? chain.rpcUrls.default.http[0]!;

// Local mode: fresh throwaway keys, funded with anvil_setBalance. (anvil's well-known keys are EIP-7702
// delegated on Celo Sepolia, which breaks ERC-721 safeMint in the Identity registry.)
const ANVIL_ADMIN = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as const; // public test key
const LOCAL_KEYS = Array.from({ length: 4 }, () => generatePrivateKey());
const key = (env: string, i: number) => (LOCAL ? LOCAL_KEYS[i]! : (process.env[env] as Hex | undefined)) ?? missing(env);
function missing(env: string): never {
  throw new Error(`${env} not set (see .env.example)`);
}

const publicClient = createPublicClient({ chain, transport: http(rpc) });
const sdkFor = (pk: Hex) =>
  new AgentEscrow({
    publicClient,
    walletClient: createWalletClient({ chain, transport: http(rpc), account: privateKeyToAccount(pk) }),
    deployment: dep,
    logChunk: 5_000n,
  });

const buyer = sdkFor(key("SEPOLIA_BUYER_PK", 1));
const provider = sdkFor(key("SEPOLIA_PROVIDER_PK", 2));
const validator = sdkFor(key("SEPOLIA_VALIDATOR_PK", 3));
const relayer = sdkFor(key("SEPOLIA_DEPLOYER_PK", 0));
const addr = (s: AgentEscrow) => s.walletClient!.account!.address;

const token = Object.values(dep.tokens)[0] as Address;
const mockAbi = parseAbi(["function mint(address to, uint256 amount)", "function balanceOf(address) view returns (uint256)"]);
const t0 = Date.now();
const step = (s: string) => console.log(`\n[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}`);
let failures = 0;
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
  if (!ok) failures++;
};

async function now(): Promise<bigint> {
  return (await publicClient.getBlock()).timestamp;
}

async function main() {
  console.log(`AgentEscrow e2e on chain ${dep.chainId} via ${rpc}${LOCAL ? " (local fork)" : ""}`);
  console.log(`core ${dep.core}\nopenHook ${dep.openHook}\nstrictHook ${dep.strictHook}\nevaluator ${dep.evaluator}`);

  if (LOCAL) {
    step("local: fund fresh keys and authorise the validator (admin = anvil account 0)");
    for (const s of [buyer, provider, validator, relayer]) {
      await publicClient.request({ method: "anvil_setBalance" as never, params: [addr(s), "0x56BC75E2D63100000"] as never });
    }
    const admin = createWalletClient({ chain, transport: http(rpc), account: privateKeyToAccount(ANVIL_ADMIN) });
    const h = await admin.writeContract({
      address: dep.evaluator,
      abi: parseAbi(["function setValidator(address validator, bool authorized)"]),
      functionName: "setValidator",
      args: [addr(validator), true],
    });
    await publicClient.waitForTransactionReceipt({ hash: h });
  }

  step("validator must be authorised on the evaluator");
  const isVal = await publicClient.readContract({
    address: dep.evaluator,
    abi: parseAbi(["function isValidator(address) view returns (bool)"]),
    functionName: "isValidator",
    args: [addr(validator)],
  });
  check("validator authorised", isVal, addr(validator));
  if (!isVal) throw new Error("Deploy with VALIDATORS=<validator address>");

  step("provider registers an ERC-8004 agent (real Identity Registry)");
  const { agentId } = await provider.registerAgent(`data:application/json;base64,${Buffer.from(
    JSON.stringify({ type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1", name: "e2e-provider", description: "AgentEscrow e2e", services: [{ name: "agentescrow", endpoint: "local", capabilities: ["rates"] }], registrations: [] }),
  ).toString("base64")}`);
  console.log(`  agentId ${agentId}`);

  if (dep.chainId !== 42220) {
    step("mint test token to buyer (testnet mock token, public mint)");
    const mh = await relayer.walletClient!.writeContract({ address: token, abi: mockAbi, functionName: "mint", args: [addr(buyer), 100_000_000n], chain, account: relayer.walletClient!.account! });
    await publicClient.waitForTransactionReceipt({ hash: mh });
  }

  // Live testnet cannot warp time: start the expiry job first (core minimum is now + 5 min).
  let j3live: bigint | undefined;
  let j3exp = 0n;
  if (!LOCAL) {
    step("job 3 (live): create + fund an expiring job now; it is checked at the end");
    j3exp = (await now()) + 330n;
    const j3 = await buyer.createJob({ provider: addr(provider), providerAgentId: agentId, expiresAt: j3exp, description: "never delivered", mode: "open" });
    await provider.setBudget(j3.jobId, token, 900_000n);
    await buyer.fund(j3.jobId);
    j3live = j3.jobId;
  }

  // ── Job 1: success through a signed verdict relayed by a third party ──
  step("job 1: create (OPEN hook, SignedVerdictEvaluator) -> budget -> fund");
  const exp = (await now()) + 3600n;
  const j1 = await buyer.createJob({ provider: addr(provider), providerAgentId: agentId, expiresAt: exp, description: "USD/EUR snapshot", mode: "open" });
  await provider.setBudget(j1.jobId, token, 1_500_000n);
  await buyer.fund(j1.jobId);
  check("job 1 funded", (await buyer.getJob(j1.jobId)).status === JobStatus.Funded, `jobId ${j1.jobId}`);

  step("job 1: provider submits deliverable hash");
  await provider.submit(j1.jobId, deliverableHash(JSON.stringify({ pair: "USD/EUR", rate: "0.9312", at: Number(await now()) })));

  step("job 1: validator signs approve off-chain; a relayer pays gas");
  const v1 = await validator.signVerdict({ jobId: j1.jobId, approve: true, reason: "within tolerance", deadline: (await now()) + 600n });
  await relayer.relayVerdict(v1);
  check("job 1 completed", (await buyer.getJob(j1.jobId)).status === JobStatus.Completed);

  step("job 1: verify receipt independently");
  const r1 = await buyer.verifyReceipt(j1.jobId);
  for (const c of r1.checks) check(c.name, c.pass, c.detail);

  // ── Job 2: rejection (OPEN mode never writes negative feedback) ──
  step("job 2: rejection via signed verdict");
  const j2 = await buyer.createJob({ provider: addr(provider), providerAgentId: agentId, expiresAt: (await now()) + 3600n, description: "USD/KES snapshot", mode: "open" });
  await provider.setBudget(j2.jobId, token, 700_000n);
  await buyer.fund(j2.jobId);
  await provider.submit(j2.jobId, deliverableHash("stale rate"));
  await relayer.relayVerdict(await validator.signVerdict({ jobId: j2.jobId, approve: false, reason: "rate stale", deadline: (await now()) + 600n }));
  check("job 2 rejected", (await buyer.getJob(j2.jobId)).status === JobStatus.Rejected);
  const r2 = await buyer.verifyReceipt(j2.jobId);
  check("job 2 receipt verifies (outcome recorded, not scored in OPEN)", r2.pass, r2.receipt ? `scored=${r2.receipt.scored}` : "");

  // ── Job 3: expiry (needs time travel => local only) ──
  if (LOCAL) {
    step("job 3: expiry -> claimRefund -> recordExpiry (permissionless)");
    const j3 = await buyer.createJob({ provider: addr(provider), providerAgentId: agentId, expiresAt: (await now()) + 400n, description: "never delivered", mode: "open" });
    await provider.setBudget(j3.jobId, token, 900_000n);
    await buyer.fund(j3.jobId);
    await publicClient.request({ method: "evm_increaseTime" as never, params: [3600] as never });
    await publicClient.request({ method: "evm_mine" as never, params: [] as never });
    await relayer.claimRefund(j3.jobId);
    await relayer.recordExpiry(j3.jobId);
    check("job 3 expired", (await buyer.getJob(j3.jobId)).status === JobStatus.Expired);
    const r3 = await buyer.verifyReceipt(j3.jobId);
    for (const c of r3.checks) check(`job 3: ${c.name}`, c.pass, c.detail);
  }

  if (j3live !== undefined) {
    step("job 3 (live): wait for expiry, then claimRefund + recordExpiry");
    while ((await now()) <= j3exp) await new Promise((r) => setTimeout(r, 10_000));
    await relayer.claimRefund(j3live);
    await relayer.recordExpiry(j3live);
    check("job 3 expired", (await buyer.getJob(j3live)).status === JobStatus.Expired);
    const r3 = await buyer.verifyReceipt(j3live);
    for (const c of r3.checks) check(`job 3: ${c.name}`, c.pass, c.detail);
  }

  // ── STRICT guard: unverified humans cannot fund a STRICT job ──
  step("STRICT hook: unverified client is blocked at fund (Self Agent ID required)");
  const js = await buyer.createJob({ provider: addr(provider), providerAgentId: agentId, expiresAt: (await now()) + 3600n, description: "strict", mode: "strict" });
  await provider.setBudget(js.jobId, token, 1_000_000n);
  let blocked = false;
  try {
    await buyer.fund(js.jobId);
  } catch (e) {
    blocked = /NotHumanVerified|reverted/i.test(String(e));
  }
  check("STRICT fund reverted for non-Self-verified parties", blocked);

  step("verified reputation (from hook events) vs registry summary");
  const rep = await buyer.getVerifiedReputation(agentId, { mode: "open" });
  console.log(`  jobs=${rep.jobs} successRate=${rep.successRate} uniqueCounterparties=${rep.uniqueCounterparties} confidence=${rep.confidence} (${rep.confidenceBasis})`);
  console.log(`  registry getSummary([openHook]) count=${rep.registry.count} value=${rep.registry.value}`);
  check("registry count matches scored jobs", rep.registry.count === BigInt(rep.jobs), `${rep.registry.count} vs ${rep.jobs}`);

  console.log(`\n${failures === 0 ? "E2E PASSED" : `E2E FAILED (${failures})`} in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
