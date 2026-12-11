#!/usr/bin/env node
/**
 * agentescrow verify <jobId> [--deployment <file>] [--rpc <url>] [--json]
 * agentescrow reputation <agentId> [--mode strict|open|both] ...
 *
 * "Don't trust us. Check." Everything is recomputed from chain data via a public RPC.
 */
import { readFileSync } from "node:fs";
import { createPublicClient, http, type Chain } from "viem";
import { celo, celoSepolia } from "viem/chains";
import { AgentEscrow, deploymentFromJson, type DeploymentJson } from "@agentescrow/sdk";

const argv = process.argv.slice(2);
const flag = (k: string) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const positional = argv.filter((a, i) => !a.startsWith("--") && !(argv[i - 1] ?? "").startsWith("--"));
const [cmd, idArg] = positional;
const asJson = argv.includes("--json");

function usage(): never {
  console.log(`usage:
  agentescrow verify <jobId> --deployment <deployments/42220.json> [--rpc <url>] [--json]
  agentescrow reputation <agentId> --deployment <file> [--mode strict|open|both] [--json]`);
  process.exit(2);
}

const replacer = (_: string, v: unknown) => (typeof v === "bigint" ? v.toString() : v);

async function main() {
  if (!cmd || !idArg || !["verify", "reputation"].includes(cmd)) usage();
  const depFile = flag("deployment") ?? process.env.AGENTESCROW_DEPLOYMENT;
  if (!depFile) usage();
  const dep = deploymentFromJson(JSON.parse(readFileSync(depFile, "utf8")) as DeploymentJson);
  const chain: Chain = dep.chainId === 42220 ? celo : celoSepolia;
  const publicClient = createPublicClient({ chain, transport: http(flag("rpc") ?? chain.rpcUrls.default.http[0]) });
  const ae = new AgentEscrow({ publicClient, deployment: dep });

  if (cmd === "verify") {
    const res = await ae.verifyReceipt(BigInt(idArg));
    if (asJson) {
      console.log(JSON.stringify(res, replacer, 2));
    } else {
      console.log(`AgentEscrow receipt check: job ${idArg} on chain ${dep.chainId} (core ${dep.core})`);
      for (const c of res.checks) console.log(`  ${c.pass ? "PASS" : "FAIL"}  ${c.name}\n        ${c.detail}`);
      if (res.receipt) {
        const r = res.receipt;
        console.log(`  outcome: ${r.terminalStatusName}, scored=${r.scored}, value=${r.value}, budget=${r.budget} of ${r.token}`);
        console.log(`  hash:    ${r.feedbackHash}\n  formula: ${r.formula}`);
      }
      console.log(res.pass ? "\nRESULT: PASS" : "\nRESULT: FAIL");
    }
    process.exit(res.pass ? 0 : 1);
  }

  const mode = (flag("mode") ?? "strict") as "strict" | "open" | "both";
  const rep = await ae.getVerifiedReputation(BigInt(idArg), { mode });
  console.log(JSON.stringify(rep, replacer, 2));
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
