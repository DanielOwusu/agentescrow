/**
 * Writes the admin setup for a deployment as a Safe Transaction Builder batch (JSON), for the Safe owners to
 * import, review and sign. This script sends nothing and needs no key.
 *
 *   npx tsx scripts/safe-batch.ts --deployment contracts/deployments/42220.json --safe 0xSafe \
 *     --validators 0xVal1,0xVal2 [--out contracts/script/safe/42220-admin-setup.json]
 *
 * Calls in the batch (each one is also printed so it can be checked by hand):
 *   core.setHookWhitelist(strictHook, true)
 *   core.setHookWhitelist(openHook, true)
 *   core.setPaymentTokenAllowed(token, true) for every deployment token (mainnet: USDC, USDT)
 *   evaluator.setValidator(v, true) for every validator
 * Fees stay at 0 (the core's initial value); the batch never calls setPlatformFee/setEvaluatorFee.
 *
 * Before signing, confirm in the Safe UI that every call decodes to the function above (the Transaction Builder
 * shows the decoded calldata). Then run scripts/check-admin.ts to verify the result onchain.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { encodeFunctionData, getAddress, isAddress, keccak256, parseAbi, toHex, type Address, type Hex } from "viem";

const argv = process.argv.slice(2);
const arg = (k: string) => (argv.includes(`--${k}`) ? argv[argv.indexOf(`--${k}`) + 1] : undefined);
const depPath = arg("deployment") ?? fail("--deployment required");
const safe = arg("safe") ?? fail("--safe required (the Safe that is ADMIN)");
if (!isAddress(safe)) fail("--safe is not an address");
const validators = (arg("validators") ?? "").split(",").filter(Boolean).map((v) => (isAddress(v) ? getAddress(v) : fail(`bad validator ${v}`)));

const dep = JSON.parse(readFileSync(depPath, "utf8")) as {
  chainId: number;
  core: Address;
  evaluator: Address;
  strictHook: Address;
  openHook: Address;
  tokens: Address[];
  admin: Address;
};
if (getAddress(dep.admin) !== getAddress(safe)) fail(`deployment admin ${dep.admin} is not the Safe ${safe}`);

const coreAbi = parseAbi(["function setHookWhitelist(address hook, bool status)", "function setPaymentTokenAllowed(address token, bool status)"]);
const evalAbi = parseAbi(["function setValidator(address validator, bool authorized)"]);

interface Tx {
  to: Address;
  value: "0";
  data: Hex;
  contractMethod: null;
  contractInputsValues: null;
}
const txs: { tx: Tx; label: string }[] = [];
const add = (to: Address, data: Hex, label: string) => txs.push({ tx: { to, value: "0", data, contractMethod: null, contractInputsValues: null }, label });

add(dep.core, encodeFunctionData({ abi: coreAbi, functionName: "setHookWhitelist", args: [dep.strictHook, true] }), `core.setHookWhitelist(strictHook ${dep.strictHook}, true)`);
add(dep.core, encodeFunctionData({ abi: coreAbi, functionName: "setHookWhitelist", args: [dep.openHook, true] }), `core.setHookWhitelist(openHook ${dep.openHook}, true)`);
for (const t of dep.tokens) add(dep.core, encodeFunctionData({ abi: coreAbi, functionName: "setPaymentTokenAllowed", args: [t, true] }), `core.setPaymentTokenAllowed(${t}, true)`);
for (const v of validators) add(dep.evaluator, encodeFunctionData({ abi: evalAbi, functionName: "setValidator", args: [v, true] }), `evaluator.setValidator(${v}, true)`);

const batch = {
  version: "1.0",
  chainId: String(dep.chainId),
  createdAt: Date.now(),
  meta: {
    name: `AgentEscrow admin setup (chain ${dep.chainId})`,
    description: "Whitelist the AgentEscrow hooks, allow payment tokens, authorise validators. Fees stay 0.",
    txBuilderVersion: "1.16.5",
    createdFromSafeAddress: getAddress(safe),
    createdFromOwnerAddress: "",
  },
  transactions: txs.map((t) => t.tx),
};

const out = arg("out") ?? `contracts/script/safe/${dep.chainId}-admin-setup.json`;
mkdirSync(dirname(out), { recursive: true });
const body = JSON.stringify(batch, null, 2);
writeFileSync(out, body + "\n");
console.log(`Safe batch for ${safe} on chain ${dep.chainId}: ${txs.length} calls`);
txs.forEach((t, i) => console.log(`  ${i + 1}. ${t.label}`));
console.log(`written to ${out} (keccak256 ${keccak256(toHex(body))})`);

function fail(m: string): never {
  console.error(m);
  process.exit(2);
}
