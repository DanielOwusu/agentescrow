import type { Address } from "viem";

export interface RegistrationService {
  name: string;
  endpoint: string;
  version?: string;
  [k: string]: unknown;
}

export interface RegistrationFile {
  type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1";
  name: string;
  description: string;
  image?: string;
  services: RegistrationService[];
  x402Support?: boolean;
  active?: boolean;
  registrations: { agentId: number; agentRegistry: string }[];
  supportedTrust?: string[];
  [k: string]: unknown;
}

export interface BuildRegistrationInput {
  name: string;
  description: string;
  image?: string;
  services?: RegistrationService[];
  x402Support?: boolean;
  /** Known after register(); can be added in a second setAgentURI. */
  agentId?: number;
  chainId: number;
  identityRegistry: Address;
  /** AgentEscrow service entry: where buyers can reach this provider for escrowed jobs. */
  agentEscrow?: { core: Address; hook: Address; capabilities: string[]; quoteEndpoint?: string };
}

/** Builds an ERC-8004 registration-v1 file (format per ERC8004SPEC.md) with an `agentescrow` service entry. */
export function buildRegistrationFile(i: BuildRegistrationInput): RegistrationFile {
  const services: RegistrationService[] = [...(i.services ?? [])];
  if (i.agentEscrow) {
    services.push({
      name: "agentescrow",
      endpoint: i.agentEscrow.quoteEndpoint ?? `eip155:${i.chainId}:${i.agentEscrow.core}`,
      version: "1",
      erc8183Core: `eip155:${i.chainId}:${i.agentEscrow.core}`,
      hook: `eip155:${i.chainId}:${i.agentEscrow.hook}`,
      capabilities: i.agentEscrow.capabilities,
    });
  }
  return {
    type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1",
    name: i.name,
    description: i.description,
    ...(i.image ? { image: i.image } : {}),
    services,
    x402Support: i.x402Support ?? false,
    active: true,
    registrations:
      i.agentId !== undefined
        ? [{ agentId: i.agentId, agentRegistry: `eip155:${i.chainId}:${i.identityRegistry}` }]
        : [],
    supportedTrust: ["reputation"],
  };
}

export function capabilitiesOf(file: Partial<RegistrationFile>): string[] {
  const s = file.services?.find((x) => x.name === "agentescrow");
  const caps = s?.["capabilities"];
  return Array.isArray(caps) ? caps.filter((c): c is string => typeof c === "string") : [];
}
