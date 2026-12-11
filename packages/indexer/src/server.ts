import { readFileSync } from "node:fs";
import { createPublicClient, http, type Chain } from "viem";
import { celo, celoSepolia } from "viem/chains";
import { AgentEscrow, deploymentFromJson, type DeploymentJson } from "@agentescrow/sdk";
import { Store } from "./store.js";
import { startServer, syncOnce } from "./app.js";

const depFile = process.env.AGENTESCROW_DEPLOYMENT ?? "contracts/deployments/42220.json";
const dep = deploymentFromJson(JSON.parse(readFileSync(depFile, "utf8")) as DeploymentJson);
const chain: Chain = dep.chainId === 42220 ? celo : celoSepolia;
const publicClient = createPublicClient({ chain, transport: http(process.env.RPC_URL ?? chain.rpcUrls.default.http[0]) });
const ae = new AgentEscrow({ publicClient, deployment: dep });
const store = new Store(process.env.DB_PATH ?? "agentescrow.sqlite");
const explorerUrl = dep.chainId === 42220 ? "https://celo.blockscout.com" : "https://celo-sepolia.blockscout.com";
const port = Number(process.env.PORT ?? 8787);

startServer({ ae, store, explorerUrl }, port);
console.log(`indexer on :${port} for core ${dep.core} (chain ${dep.chainId})`);
const loop = async () => {
  try {
    const n = await syncOnce({ ae, store });
    if (n) console.log(`synced ${n} outcomes`);
  } catch (e) {
    console.error("sync error", (e as Error).message);
  }
  setTimeout(loop, Number(process.env.SYNC_MS ?? 15_000));
};
void loop();
