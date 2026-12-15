/**
 * Points an agent's AgentEscrow endpoint at a new public origin, keeping the rest of its registration file.
 * Use it when a provider moves host (for example a temporary tunnel was replaced). Sends one tx: setAgentURI.
 *
 *   AGENTESCROW_MAINNET_OK=1 npx tsx scripts/set-agent-endpoint.ts --deployment contracts/deployments/42220.json \
 *     --agent-id 10360 --key-env AE_FAULTY_PROVIDER_PK --url https://new-host [--dry-run]
 *
 * The key is read from the named env var (load ~/.agentescrow/mainnet.env first) and is never printed.
 */
import { agentContext, registrationOf } from "../agents/common/src/index.js";
import type { Hex } from "viem";

const argv = process.argv.slice(2);
const arg = (k: string) => (argv.includes(`--${k}`) ? argv[argv.indexOf(`--${k}`) + 1] : undefined);
const fail = (m: string): never => {
  console.error(m);
  process.exit(1);
};
const depPath = arg("deployment") ?? fail("--deployment required");
const agentId = BigInt(arg("agent-id") ?? fail("--agent-id required"));
const keyEnv = arg("key-env") ?? fail("--key-env required (name of the env var holding the agent owner's key)");
const url = (arg("url") ?? fail("--url required")).replace(/\/$/, "");
if (!/^https:\/\/[^/]+$/.test(url)) fail("--url must be an https origin, no path");

const c = agentContext({ deploymentPath: depPath, privateKey: (process.env[keyEnv] ?? fail(`${keyEnv} not set`)) as Hex });
const owner = await c.publicClient.readContract({
  address: c.deployment.identityRegistry,
  abi: [{ type: "function", name: "ownerOf", stateMutability: "view", inputs: [{ type: "uint256" }], outputs: [{ type: "address" }] }],
  functionName: "ownerOf",
  args: [agentId],
});
if (owner.toLowerCase() !== c.address.toLowerCase()) fail(`agent ${agentId} is owned by ${owner}, not ${c.address}`);

const file = (await registrationOf(c.ae, agentId)) as { services?: { name: string; endpoint: string }[] };
const svc = file.services?.find((s) => s.name === "agentescrow") ?? fail(`agent ${agentId} has no agentescrow service entry`);
const before = svc.endpoint;
svc.endpoint = `${url}${new URL(before).pathname}`;
console.log(`agent ${agentId} (owner ${c.address})\n  endpoint ${before}\n        -> ${svc.endpoint}`);
if (argv.includes("--dry-run")) process.exit(0);

const hash = await c.ae.setAgentURI(agentId, `data:application/json;base64,${Buffer.from(JSON.stringify(file)).toString("base64")}`);
const after = (await registrationOf(c.ae, agentId)) as typeof file;
const ok = after.services?.find((s) => s.name === "agentescrow")?.endpoint === svc.endpoint;
console.log(`  tx ${hash}\n  ${ok ? "ENDPOINT UPDATED" : "ENDPOINT NOT UPDATED (read back differs)"}`);
process.exit(ok ? 0 : 1);
