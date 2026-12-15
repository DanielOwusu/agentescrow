import { readFileSync } from "node:fs";
import { createPublicClient, createWalletClient, http, type Address, type Chain, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { celo, celoSepolia } from "viem/chains";
import { AgentEscrow, deploymentFromJson, knownDeployment, type DeploymentJson } from "@agentescrow/sdk";
import type { BridgeOptions } from "./server.js";

/**
 * Env:
 *  AGENTESCROW_DEPLOYMENT   optional path to deployments/<chainId>.json (default: built-in deployment for AGENTESCROW_CHAIN)
 *  AGENTESCROW_CHAIN        42220 (Celo mainnet, default) or 11142220 (Celo Sepolia)
 *  RPC_URL                  optional RPC override
 *  AGENTESCROW_ALLOW_SEND   "true" to let the bridge sign and send (default: unsigned txs only)
 *  AGENTESCROW_SIGNER_PK    scoped agent key, only read when sending is allowed
 *  AGENTESCROW_SPEND_CAP    max total funded budget per process in token base units (default 5000000 = 5 USDC)
 */
export function bridgeOptionsFromEnv(env = process.env): BridgeOptions {
  const file = env.AGENTESCROW_DEPLOYMENT;
  const dep = file
    ? deploymentFromJson(JSON.parse(readFileSync(file, "utf8")) as DeploymentJson)
    : knownDeployment(Number(env.AGENTESCROW_CHAIN ?? 42220));
  const chain: Chain = dep.chainId === 42220 ? celo : celoSepolia;
  const transport = http(env.RPC_URL ?? chain.rpcUrls.default.http[0]);
  const publicClient = createPublicClient({ chain, transport });
  const ae = new AgentEscrow({ publicClient, deployment: dep });
  const allowSend = env.AGENTESCROW_ALLOW_SEND === "true";
  let signer: AgentEscrow | undefined;
  if (allowSend) {
    const pk = env.AGENTESCROW_SIGNER_PK as Hex | undefined;
    if (!pk) throw new Error("AGENTESCROW_ALLOW_SEND=true needs AGENTESCROW_SIGNER_PK");
    signer = new AgentEscrow({ publicClient, walletClient: createWalletClient({ chain, transport, account: privateKeyToAccount(pk) }), deployment: dep });
  }
  return {
    ae,
    signer,
    allowSend,
    spendCap: BigInt(env.AGENTESCROW_SPEND_CAP ?? "5000000"),
    tokenAllowlist: env.AGENTESCROW_TOKENS ? (env.AGENTESCROW_TOKENS.split(",") as Address[]) : undefined,
  };
}
