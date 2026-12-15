/**
 * S2 evidence: one human, two Self-registered agents. Agent A hires agent B through the STRICT hook, and the
 * hook must block the payment with SameHuman(A, B). The blocked `fund` is mined as a reverted tx so it stays
 * visible onchain, like S1.
 *
 *   AGENTESCROW_MAINNET_OK=1 npx tsx scripts/same-human-revert.ts --deployment contracts/deployments/42220.json \
 *     --key-a ~/.agentescrow/self/daniel-a.key --key-b ~/.agentescrow/self/daniel-b.key --i-have-daniels-approval [--rpc URL]
 *
 * Keys are read from the files (and DEPLOYER_PK / AE_BUYER_PK from env for top-ups) and never printed.
 * Top-ups, only when below the minimum: CELO for A and B from the deployer, the job budget in USDC for A
 * from the buyer agent. B registers an ERC-8004 agent unless --agent-id-b is given.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { createWalletClient, http, parseAbi, type Abi, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { buildRegistrationFile, celoTrustHookAbi, erc8183Abi } from "../packages/sdk/src/index.js";
import { agentContext } from "../agents/common/src/index.js";

const argv = process.argv.slice(2);
const arg = (k: string) => (argv.includes(`--${k}`) ? argv[argv.indexOf(`--${k}`) + 1] : undefined);
const fail = (m: string): never => {
  console.error(m);
  process.exit(1);
};
const depPath = arg("deployment") ?? fail("--deployment required");
const rpc = arg("rpc"); // e.g. a local anvil fork for the rehearsal
const dep = JSON.parse(readFileSync(depPath, "utf8")) as { chainId: number };
const MAINNET = dep.chainId === 42220;
if (MAINNET && !argv.includes("--i-have-daniels-approval")) fail("Mainnet needs --i-have-daniels-approval (and AGENTESCROW_MAINNET_OK=1).");
const readKey = (p: string) => readFileSync(p.replace(/^~/, homedir()), "utf8").trim() as Hex;
const keyA = readKey(arg("key-a") ?? fail("--key-a required"));
const keyB = readKey(arg("key-b") ?? fail("--key-b required"));
const tokenNames = MAINNET ? ["USDC", "USDT"] : ["tUSDC"];
const A = agentContext({ deploymentPath: depPath, rpc, privateKey: keyA, tokenNames });
const B = agentContext({ deploymentPath: depPath, rpc, privateKey: keyB, tokenNames });
const pc = A.publicClient;
const d = A.deployment;
const token = (d.tokens.USDC ?? Object.values(d.tokens)[0]) as Address;
const BUDGET = 150_000n;
const MIN_CELO_A = 300_000_000_000_000_000n; // 0.30: createJob, approve, fund with explicit gas
const MIN_CELO_B = 350_000_000_000_000_000n; // 0.35: ERC-8004 register (large data URI), setBudget
const explorer = MAINNET ? "https://celo.blockscout.com" : "https://celo-sepolia.blockscout.com";
const erc20 = parseAbi(["function balanceOf(address) view returns (uint256)", "function transfer(address,uint256) returns (bool)", "function approve(address,uint256) returns (bool)"]);
const selfAbi = parseAbi([
  "function getAgentId(bytes32) view returns (uint256)",
  "function isVerifiedAgent(bytes32) view returns (bool)",
  "function isProofFresh(uint256) view returns (bool)",
  "function sameHuman(uint256,uint256) view returns (bool)",
]);
const txs: Record<string, Hex> = {};
let failures = 0;
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
  if (!ok) failures++;
};
const fmt = (wei: bigint, dec: number) => (Number(wei) / 10 ** dec).toFixed(4);

async function selfIdOf(addr: Address) {
  const key = `0x${addr.slice(2).toLowerCase().padStart(64, "0")}` as Hex;
  const id = await pc.readContract({ address: d.selfRegistry, abi: selfAbi, functionName: "getAgentId", args: [key] });
  const verified = await pc.readContract({ address: d.selfRegistry, abi: selfAbi, functionName: "isVerifiedAgent", args: [key] });
  const fresh = id === 0n ? false : await pc.readContract({ address: d.selfRegistry, abi: selfAbi, functionName: "isProofFresh", args: [id] });
  return { id, verified, fresh };
}

async function topUps() {
  const dk = process.env.DEPLOYER_PK as Hex | undefined;
  const bk = process.env.AE_BUYER_PK as Hex | undefined;
  for (const [who, addr, min] of [["A", A.address, MIN_CELO_A], ["B", B.address, MIN_CELO_B]] as const) {
    const bal = await pc.getBalance({ address: addr });
    if (bal >= min) continue;
    const k = dk ?? fail(`agent ${who} holds ${fmt(bal, 18)} CELO, needs ${fmt(min, 18)}: set DEPLOYER_PK (source ~/.agentescrow/mainnet.env) or fund it by hand`);
    const w = createWalletClient({ chain: A.chain, transport: http(rpc), account: privateKeyToAccount(k) });
    const h = await w.sendTransaction({ to: addr, value: min - bal + 20_000_000_000_000_000n });
    await pc.waitForTransactionReceipt({ hash: h });
    txs[`topUpCelo${who}`] = h;
    console.log(`  topped up agent ${who} with CELO from the deployer`);
  }
  const usdc = await pc.readContract({ address: token, abi: erc20, functionName: "balanceOf", args: [A.address] });
  if (usdc < BUDGET) {
    const k = bk ?? fail(`agent A holds ${fmt(usdc, 6)} USDC, needs ${fmt(BUDGET, 6)}: set AE_BUYER_PK or send USDC by hand`);
    const w = createWalletClient({ chain: A.chain, transport: http(rpc), account: privateKeyToAccount(k) });
    const h = await w.writeContract({ address: token, abi: erc20, functionName: "transfer", args: [A.address, BUDGET - usdc] });
    await pc.waitForTransactionReceipt({ hash: h });
    txs.topUpUsdcA = h;
    console.log(`  sent ${fmt(BUDGET - usdc, 6)} USDC to agent A from the buyer agent`);
  }
}

async function main() {
  console.log(`S2 same-human revert on chain ${dep.chainId}`);
  console.log(`  agent A (client)   ${A.address}\n  agent B (provider) ${B.address}`);

  // 1. preconditions, all read-only
  const sa = await selfIdOf(A.address);
  const sb = await selfIdOf(B.address);
  check("agent A is a Self-verified agent with a fresh proof", sa.verified && sa.fresh, `Self agent ${sa.id}`);
  check("agent B is a Self-verified agent with a fresh proof", sb.verified && sb.fresh, `Self agent ${sb.id}`);
  const same = await pc.readContract({ address: d.selfRegistry, abi: selfAbi, functionName: "sameHuman", args: [sa.id, sb.id] });
  check("Self registry says A and B are the same human", same);
  if (failures) fail("preconditions failed; nothing sent");

  // 2. gas and budget
  await topUps();

  // 3. B needs an ERC-8004 identity so the STRICT binding check passes and the human check is reached
  let agentIdB = arg("agent-id-b") ? BigInt(arg("agent-id-b")!) : 0n;
  if (!agentIdB) {
    const file = buildRegistrationFile({
      name: "agentescrow-staged-same-human-provider",
      description: "STAGED test provider: registered with the same passport as its client, so the STRICT hook must refuse the job",
      chainId: d.chainId,
      identityRegistry: d.identityRegistry,
      agentEscrow: { core: d.core, hook: d.strictHook, capabilities: ["rates"] },
    });
    const r = await B.ae.registerAgent(`data:application/json;base64,${Buffer.from(JSON.stringify(file)).toString("base64")}`);
    agentIdB = r.agentId;
    txs.registerB = r.hash;
    console.log(`  agent B registered as ERC-8004 agent ${agentIdB}`);
  }

  // 4. STRICT job A -> B, priced by B, approved by A
  const expiresAt = (await pc.getBlock()).timestamp + 3600n;
  const job = await A.ae.createJob({ provider: B.address, providerAgentId: agentIdB, expiresAt, description: "rates:EURm", mode: "strict" });
  txs.create = job.hash;
  console.log(`  created STRICT job ${job.jobId}`);
  txs.setBudget = await B.ae.setBudget(job.jobId, token, BUDGET);
  const ap = await A.ae.walletClient!.writeContract({ address: token, abi: erc20, functionName: "approve", args: [d.core, BUDGET], chain: A.chain, account: A.ae.walletClient!.account! });
  await pc.waitForTransactionReceipt({ hash: ap });
  txs.approve = ap;

  // 5. the payment: simulate to read the revert reason, then mine it with explicit gas so it stays onchain
  const fundArgs = [job.jobId, token, BUDGET, "0x"] as const;
  let reason = "none (did not revert)";
  try {
    await pc.simulateContract({ address: d.core, abi: [...erc8183Abi, ...celoTrustHookAbi] as Abi, functionName: "fund", args: fundArgs as never, account: A.address });
  } catch (e) {
    // Match by name, not instanceof: the agents package and this script can load different viem copies.
    type Reverted = { name: string; data?: { errorName?: string; args?: readonly unknown[] } };
    const walk = (e as { walk?: (f: (x: unknown) => boolean) => unknown }).walk;
    const r = (walk ? walk.call(e, (x) => (x as Reverted)?.name === "ContractFunctionRevertedError") : null) as Reverted | null;
    reason = r?.data?.errorName ? `${r.data.errorName}(${(r.data.args ?? []).join(", ")})` : (e as Error).message.slice(0, 120);
  }
  check("fund simulation reverts with SameHuman(A, B)", reason.startsWith("SameHuman(") && reason.toLowerCase().includes(A.address.toLowerCase().slice(2, 10)), reason);
  const h = await A.ae.walletClient!.writeContract({ address: d.core, abi: erc8183Abi as Abi, functionName: "fund", args: fundArgs as never, gas: 400_000n, chain: A.chain, account: A.ae.walletClient!.account! });
  const rc = await pc.waitForTransactionReceipt({ hash: h });
  txs.revertedFund = h;
  check("fund mined as reverted onchain", rc.status === "reverted", h);
  const j = await A.ae.getJob(job.jobId);
  check("job stayed unfunded (no USDC moved into escrow)", j.status === 0, `status ${j.status}`);

  // 6. record
  mkdirSync("docs/evidence-runs", { recursive: true });
  const file = `docs/evidence-runs/${dep.chainId}-same-human-${new Date().toISOString().slice(0, 19).replace(/:/g, "")}.json`;
  const row = { id: "S2", jobId: job.jobId.toString(), outcome: "fund-reverted", staged: true, reason, selfAgents: { a: sa.id.toString(), b: sb.id.toString() }, erc8004AgentB: agentIdB.toString(), client: A.address, provider: B.address, txs, note: "STRICT gate: two agents registered with one passport cannot transact with each other" };
  writeFileSync(file, JSON.stringify({ chainId: dep.chainId, deployment: d, rows: [row] }, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2) + "\n");
  console.log(`\nwritten ${file}`);
  console.log(`| S2 | ${job.jobId} | fund-reverted (staged): ${reason} | ${Object.entries(txs).map(([k, x]) => `[${k}](${explorer}/tx/${x})`).join(", ")} |`);
  console.log(failures === 0 ? "\nSAME-HUMAN REVERT OK" : `\nSAME-HUMAN REVERT: ${failures} check(s) failed`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error((e as Error).message?.replace(/0x[0-9a-fA-F]{64}(?![0-9a-fA-F])/g, (m) => (Object.values(txs).includes(m as Hex) ? m : "[redacted]")) ?? e);
  process.exit(1);
});
