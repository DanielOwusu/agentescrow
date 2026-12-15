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

/**
 * AgentEscrow's own deployments, copied from contracts/deployments/<chainId>.json (all sources verified on Blockscout;
 * docs/evidence.md E40-E43 for mainnet). Lets `npx @agentescrow/cli` and the MCP bridge work without a checkout.
 * test/deployments.test.ts fails if these drift from the JSON files.
 */
export const AGENTESCROW_DEPLOYMENTS = {
  42220: {
    chainId: 42220,
    core: "0xfD3a52C5FDd35F54ddD3897ceBB27092b635aC26",
    evaluator: "0xb0Dec66e4fb063c89A9F81Ce45bC64620Ee34298",
    strictHook: "0xF52326f583dDa0b4F1F1555Ef51dd5824669f1D3",
    openHook: "0x8Cd93F592175b3Adc8c3cdFC7A2e643A47129f4F",
    tokens: ["0xcebA9300f2b948710d2653dD7B07f33A8B32118C", "0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e"],
    deployedAtBlock: 85378307,
  },
  11142220: {
    chainId: 11142220,
    core: "0xDDca8B78a4D58ACD713dc7fd104Df12dcaF0F371",
    evaluator: "0xb852cE5269e6fCFd824C617669E15b5E4199DcE8",
    strictHook: "0x74A63E8Ba500c5e7a51424ec2264665Ca1ed0FD8",
    openHook: "0x078ae1AE7c5f8819014D008fd50B60dcec9A29bb",
    tokens: ["0xA75e65be871A7001145Cc85E7f4E2b31e6Cd5342"],
    deployedAtBlock: 43752054,
  },
} as const satisfies Record<number, DeploymentJson>;

/** The built-in AgentEscrow deployment for a chain: 42220 (Celo mainnet, default) or 11142220 (Celo Sepolia). */
export function knownDeployment(chainId: number = 42220): Deployment {
  const j = AGENTESCROW_DEPLOYMENTS[chainId as keyof typeof AGENTESCROW_DEPLOYMENTS];
  if (!j) throw new Error(`no built-in AgentEscrow deployment for chain ${chainId} (known: 42220, 11142220)`);
  return deploymentFromJson({ ...j, tokens: [...j.tokens] }, chainId === 11142220 ? ["tUSDC"] : ["USDC", "USDT"]);
}
