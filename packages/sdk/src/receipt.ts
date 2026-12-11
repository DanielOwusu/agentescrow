import { encodeAbiParameters, keccak256, type Address, type Hex } from "viem";

export interface ReceiptFields {
  core: Address;
  jobId: bigint;
  client: Address;
  provider: Address;
  evaluator: Address;
  token: Address;
  budget: bigint;
  deliverable: Hex;
  terminalStatus: number;
  settledAt: bigint;
}

/**
 * Same formula as CeloTrustHook.computeFeedbackHash:
 * keccak256(abi.encode(core, jobId, client, provider, evaluator, token, budget, deliverable, terminalStatus, settledAt))
 */
export function computeReceiptHash(f: ReceiptFields): Hex {
  return keccak256(
    encodeAbiParameters(
      [
        { type: "address" },
        { type: "uint256" },
        { type: "address" },
        { type: "address" },
        { type: "address" },
        { type: "address" },
        { type: "uint256" },
        { type: "bytes32" },
        { type: "uint8" },
        { type: "uint256" },
      ],
      [f.core, f.jobId, f.client, f.provider, f.evaluator, f.token, f.budget, f.deliverable, f.terminalStatus, f.settledAt],
    ),
  );
}
