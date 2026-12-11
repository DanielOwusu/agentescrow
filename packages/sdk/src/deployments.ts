import type { Address } from "viem";
import type { Deployment } from "./types.js";

/** Registry/token addresses verified onchain 2026-12-11 (docs/evidence.md). AgentEscrow addresses come from deployments/*.json. */
export const CELO_REGISTRIES = {
  42220: {
    identityRegistry: "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432",
    reputationRegistry: "0x8004BAa17C55a88189AE136b182e5fdA19dE9b63",
    selfRegistry: "0xaC3DF9ABf80d0F5c020C06B04Cced27763355944",
    tokens: { USDC: "0xcebA9300f2b948710d2653dD7B07f33A8B32118C", USDT: "0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e" },
  },
  11142220: {
    identityRegistry: "0x8004A818BFB912233c491871b3d84c89A494BD9e",
    reputationRegistry: "0x8004B663056A597Dffe9eCcC1965A193B7388713",
    selfRegistry: "0x043DaCac8b0771DD5b444bCC88f2f8BBDBEdd379",
    tokens: {} as Record<string, Address>,
  },
} as const satisfies Record<number, Omit<Deployment, "chainId" | "core" | "evaluator" | "strictHook" | "openHook" | "deployedAtBlock">>;

/** Shape written by contracts/script/DeployAgentEscrow.s.sol. */
export interface DeploymentJson {
  chainId: number;
  core: Address;
  evaluator: Address;
  strictHook: Address;
  openHook: Address;
  tokens: Address[];
  deployedAtBlock: number;
}

export function deploymentFromJson(j: DeploymentJson, tokenNames: string[] = []): Deployment {
  const reg = CELO_REGISTRIES[j.chainId as keyof typeof CELO_REGISTRIES];
  if (!reg) throw new Error(`unsupported chain ${j.chainId}`);
  const tokens: Record<string, Address> = { ...reg.tokens };
  j.tokens.forEach((t, i) => {
    if (!Object.values(tokens).some((x) => x.toLowerCase() === t.toLowerCase())) tokens[tokenNames[i] ?? `TOKEN${i}`] = t;
  });
  return {
    chainId: j.chainId,
    core: j.core,
    evaluator: j.evaluator,
    strictHook: j.strictHook,
    openHook: j.openHook,
    identityRegistry: reg.identityRegistry,
    reputationRegistry: reg.reputationRegistry,
    selfRegistry: reg.selfRegistry,
    tokens,
    deployedAtBlock: BigInt(j.deployedAtBlock),
  };
}
