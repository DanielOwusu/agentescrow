export * from "./mento.js";

import { readFileSync } from "node:fs";
import { createPublicClient, createWalletClient, http, type AbiEvent, type Address, type Chain, type Hex, type PublicClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { celo, celoSepolia } from "viem/chains";
import { fromDataSuffix, toDataSuffix } from "@celo/attribution-tags";
import { AgentEscrow, deploymentFromJson, fetchRegistrationFile, erc8004IdentityExtraAbi, type Deployment, type RegistrationFile } from "@agentescrow/sdk";

/** ERC-8021 attribution code for AgentEscrow transactions (format `[a-z0-9_]{1,32}`, per Celo docs). */
export const ATTRIBUTION_CODE = "agentescrow";

/** Decodes the ERC-8021 attribution codes at the end of a transaction's calldata (null if untagged). */
export function attributionOf(input: Hex): string[] | null {
  return fromDataSuffix(input)?.codes ?? null;
}

export function chainFor(chainId: number): Chain {
  if (chainId === 42220) return celo;
  if (chainId === 11142220) return celoSepolia;
  throw new Error(`unsupported chain ${chainId}`);
}

export interface AgentContext {
  ae: AgentEscrow;
  deployment: Deployment;
  chain: Chain;
  publicClient: PublicClient;
  address: Address;
}

/**
 * Builds a signer-backed SDK client. Mainnet needs AGENTESCROW_MAINNET_OK=1: the project owner runs mainnet
 * agents himself with small, scoped keys.
 */
export function agentContext(o: { deploymentPath: string; rpc?: string; privateKey: Hex; tokenNames?: string[]; attribution?: boolean }): AgentContext {
  const deployment = deploymentFromJson(JSON.parse(readFileSync(o.deploymentPath, "utf8")), o.tokenNames);
  if (deployment.chainId === 42220 && process.env.AGENTESCROW_MAINNET_OK !== "1") {
    throw new Error("Refusing to run on Celo mainnet without AGENTESCROW_MAINNET_OK=1");
  }
  const chain = chainFor(deployment.chainId);
  const transport = http(o.rpc ?? chain.rpcUrls.default.http[0]);
  const account = privateKeyToAccount(o.privateKey);
  const publicClient = createPublicClient({ chain, transport }) as PublicClient;
  const ae = new AgentEscrow({
    publicClient,
    walletClient: createWalletClient({ chain, transport, account }),
    deployment,
    logChunk: 5_000n,
    ...(o.attribution === false ? {} : { dataSuffix: toDataSuffix(ATTRIBUTION_CODE) as Hex }),
  });
  return { ae, deployment, chain, publicClient, address: account.address };
}

/** Read-only client for the Mento oracle on Celo mainnet (the data source, whatever chain jobs settle on). */
export function mainnetDataClient(rpc = process.env.DATA_RPC_URL ?? "https://forno.celo.org"): PublicClient {
  return createPublicClient({ chain: celo, transport: http(rpc) }) as PublicClient;
}

/** eth_getLogs in fixed block chunks (public RPCs cap the range). */
export async function scanEvents<E extends AbiEvent>(
  client: PublicClient,
  q: { address: Address; event: E; args?: Record<string, unknown>; fromBlock: bigint; toBlock?: bigint; chunk?: bigint },
) {
  const to = q.toBlock ?? (await client.getBlockNumber());
  const chunk = q.chunk ?? 5_000n;
  const out = [];
  for (let from = q.fromBlock; from <= to; from += chunk) {
    const end = from + chunk - 1n > to ? to : from + chunk - 1n;
    let logs;
    for (let i = 0; ; i++) {
      try {
        logs = await client.getLogs({ address: q.address, event: q.event, args: q.args as never, fromBlock: from, toBlock: end } as never);
        break;
      } catch (e) {
        // load-balanced RPCs: a node may not have seen the head another node reported yet
        if (i >= 6 || !/out of range|header not found|unknown block/i.test(String((e as Error).message))) throw e;
        await sleep(1500);
      }
    }
    out.push(...(logs as unknown as Array<{ args: Record<string, unknown>; blockNumber: bigint; transactionHash: Hex }>));
  }
  return { logs: out, toBlock: to };
}

export async function registrationOf(ae: AgentEscrow, agentId: bigint): Promise<Partial<RegistrationFile>> {
  const uri = await ae.publicClient.readContract({
    address: ae.deployment.identityRegistry,
    abi: erc8004IdentityExtraAbi,
    functionName: "tokenURI",
    args: [agentId],
  });
  return fetchRegistrationFile(uri);
}

/** The provider's `agentescrow` service endpoint (its quote URL). */
export function quoteEndpointOf(file: Partial<RegistrationFile>): string | null {
  const svc = file.services?.find((s) => s.name === "agentescrow");
  return svc && /^https?:\/\//.test(svc.endpoint) ? svc.endpoint : null;
}

/**
 * Deliverable URL convention (docs/decisions.md D-010): a provider serves the deliverable for job N at
 * `<origin of its agentescrow endpoint>/deliverables/<core>/<N>.json`. The onchain hash is what binds it.
 */
export function deliverableUrl(quoteEndpoint: string, core: Address, jobId: bigint): string {
  return `${new URL(quoteEndpoint).origin}/deliverables/${core.toLowerCase()}/${jobId}.json`;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set (see .env.example)`);
  return v;
}
