/**
 * Read-only preflight: checks onchain that a deployment is configured exactly as documented. It needs no key
 * and sends nothing. Run it after the deploy, again after the Safe batch, and before any job.
 *
 *   npx tsx scripts/check-admin.ts --deployment contracts/deployments/42220.json [--rpc URL] [--validators 0x..,0x..]
 *
 * Exit code 0 only if every check passes.
 */
import { readFileSync } from "node:fs";
import { createPublicClient, getAddress, http, parseAbi, type Address, type Hex } from "viem";
import { celo, celoSepolia } from "viem/chains";
import { CELO_REGISTRIES } from "../packages/sdk/src/index.js";

const argv = process.argv.slice(2);
const arg = (k: string) => (argv.includes(`--${k}`) ? argv[argv.indexOf(`--${k}`) + 1] : undefined);
const dep = JSON.parse(readFileSync(arg("deployment") ?? "contracts/deployments/42220.json", "utf8")) as {
  chainId: number;
  core: Address;
  coreImplementation: Address;
  evaluator: Address;
  strictHook: Address;
  openHook: Address;
  tokens: Address[];
  admin: Address;
  deployer: Address;
  erc8183Pin: string;
};
const chain = dep.chainId === 42220 ? celo : celoSepolia;
const client = createPublicClient({ chain, transport: http(arg("rpc") ?? chain.rpcUrls.default.http[0]) });
const validators = (arg("validators") ?? "").split(",").filter(Boolean) as Address[];
const reg = CELO_REGISTRIES[dep.chainId as keyof typeof CELO_REGISTRIES];

const coreAbi = parseAbi([
  "function DEFAULT_ADMIN_ROLE() view returns (bytes32)",
  "function ADMIN_ROLE() view returns (bytes32)",
  "function hasRole(bytes32 role, address account) view returns (bool)",
  "function whitelistedHooks(address) view returns (bool)",
  "function allowedPaymentTokens(address) view returns (bool)",
  "function platformFeeBP() view returns (uint256)",
  "function evaluatorFeeBP() view returns (uint256)",
  "function paused() view returns (bool)",
]);
const hookAbi = parseAbi([
  "function core() view returns (address)",
  "function identityRegistry() view returns (address)",
  "function reputationRegistry() view returns (address)",
  "function selfRegistry() view returns (address)",
  "function mode() view returns (uint8)",
  "function minFeedbackBudget() view returns (uint256)",
  "function isTrustedEvaluator(address) view returns (bool)",
]);
const evalAbi = parseAbi([
  "function core() view returns (address)",
  "function validatorAdmin() view returns (address)",
  "function isValidator(address) view returns (bool)",
]);
const erc20 = parseAbi(["function decimals() view returns (uint8)", "function symbol() view returns (string)"]);
const IMPL_SLOT = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc" as Hex; // EIP-1967

let failures = 0;
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
  if (!ok) failures++;
};
const eq = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const r = <T>(address: Address, abi: readonly unknown[], functionName: string, args: unknown[] = []) =>
  client.readContract({ address, abi, functionName, args } as never) as Promise<T>;

async function main() {
  console.log(`AgentEscrow admin preflight, chain ${dep.chainId}, core ${dep.core}`);

  console.log("\ncore (unmodified ERC-8183 reference behind a UUPS proxy)");
  const slot = await client.getStorageAt({ address: dep.core, slot: IMPL_SLOT });
  check("proxy points at the recorded implementation", !!slot && eq(`0x${slot.slice(-40)}`, dep.coreImplementation), dep.coreImplementation);
  check("pinned ERC-8183 commit recorded", dep.erc8183Pin === "142e669c1fd318486a4628395b629f033654dd06", dep.erc8183Pin);
  const [DA, AR] = await Promise.all([r<Hex>(dep.core, coreAbi, "DEFAULT_ADMIN_ROLE"), r<Hex>(dep.core, coreAbi, "ADMIN_ROLE")]);
  check("admin holds DEFAULT_ADMIN_ROLE", await r<boolean>(dep.core, coreAbi, "hasRole", [DA, dep.admin]), dep.admin);
  check("admin holds ADMIN_ROLE", await r<boolean>(dep.core, coreAbi, "hasRole", [AR, dep.admin]));
  if (!eq(dep.deployer, dep.admin)) {
    check("deployer holds no DEFAULT_ADMIN_ROLE", !(await r<boolean>(dep.core, coreAbi, "hasRole", [DA, dep.deployer])), dep.deployer);
    check("deployer holds no ADMIN_ROLE", !(await r<boolean>(dep.core, coreAbi, "hasRole", [AR, dep.deployer])));
  }
  if (dep.chainId === 42220) {
    const code = await client.getCode({ address: dep.admin });
    check("mainnet admin is a contract (the Safe), not an EOA", !!code && code !== "0x");
  }
  check("platform fee is 0", (await r<bigint>(dep.core, coreAbi, "platformFeeBP")) === 0n);
  check("evaluator fee is 0", (await r<bigint>(dep.core, coreAbi, "evaluatorFeeBP")) === 0n);
  check("core not paused", !(await r<boolean>(dep.core, coreAbi, "paused")));
  check("STRICT hook whitelisted", await r<boolean>(dep.core, coreAbi, "whitelistedHooks", [dep.strictHook]));
  check("OPEN hook whitelisted", await r<boolean>(dep.core, coreAbi, "whitelistedHooks", [dep.openHook]));
  for (const t of dep.tokens) {
    const [ok, dec, sym] = await Promise.all([
      r<boolean>(dep.core, coreAbi, "allowedPaymentTokens", [t]),
      r<number>(t, erc20, "decimals"),
      r<string>(t, erc20, "symbol"),
    ]);
    check(`token ${sym} allowed, 6 decimals`, ok && dec === 6, t);
  }
  if (dep.chainId === 42220) {
    for (const [n, t] of Object.entries(reg.tokens)) check(`mainnet token list includes ${n}`, dep.tokens.some((x) => eq(x, t as string)), t as string);
  }

  for (const [name, hook, mode] of [["STRICT", dep.strictHook, 1], ["OPEN", dep.openHook, 0]] as const) {
    console.log(`\n${name} hook ${hook}`);
    check("bound to this core", eq(await r<Address>(hook, hookAbi, "core"), dep.core));
    check("ERC-8004 identity registry", eq(await r<Address>(hook, hookAbi, "identityRegistry"), reg.identityRegistry));
    check("ERC-8004 reputation registry", eq(await r<Address>(hook, hookAbi, "reputationRegistry"), reg.reputationRegistry));
    // STRICT reads Self Agent ID; OPEN is built with selfRegistry = 0 (human checks disabled by design).
    const self = await r<Address>(hook, hookAbi, "selfRegistry");
    if (name === "STRICT") check("Self Agent ID registry", eq(self, reg.selfRegistry), self);
    else check("no Self registry (human checks off in OPEN mode)", eq(self, "0x0000000000000000000000000000000000000000"));
    check(`mode ${name}`, (await r<number>(hook, hookAbi, "mode")) === mode);
    const min = await r<bigint>(hook, hookAbi, "minFeedbackBudget");
    check("minFeedbackBudget > 0", min > 0n, `${min} base units`);
    if (name === "STRICT") check("SignedVerdictEvaluator is a trusted evaluator", await r<boolean>(hook, hookAbi, "isTrustedEvaluator", [dep.evaluator]));
  }

  console.log(`\nSignedVerdictEvaluator ${dep.evaluator}`);
  check("bound to this core", eq(await r<Address>(dep.evaluator, evalAbi, "core"), dep.core));
  check("validator admin is the core admin", eq(await r<Address>(dep.evaluator, evalAbi, "validatorAdmin"), dep.admin), dep.admin);
  for (const v of validators) check(`validator ${getAddress(v)} authorised`, await r<boolean>(dep.evaluator, evalAbi, "isValidator", [v]));

  console.log(failures === 0 ? "\nPREFLIGHT OK" : `\nPREFLIGHT: ${failures} check(s) failed`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
