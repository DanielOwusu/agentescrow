import type { Address, Hex } from "viem";

export enum JobStatus {
  Open = 0,
  Funded = 1,
  Submitted = 2,
  Completed = 3,
  Rejected = 4,
  Expired = 5,
}

export type HookMode = "strict" | "open";

export interface Deployment {
  chainId: number;
  core: Address;
  evaluator: Address;
  strictHook: Address;
  openHook: Address;
  identityRegistry: Address;
  reputationRegistry: Address;
  selfRegistry: Address;
  tokens: Record<string, Address>;
  deployedAtBlock: bigint;
}

export interface Job {
  id: bigint;
  client: Address;
  status: JobStatus;
  provider: Address;
  expiredAt: bigint;
  evaluator: Address;
  submittedAt: bigint;
  budget: bigint;
  hook: Address;
  paymentToken: Address;
  providerAgentId: bigint;
  description: string;
  settledAmount: bigint;
  payoutReceiver: Address;
}

export interface SignedVerdict {
  jobId: bigint;
  approve: boolean;
  reasonHash: Hex;
  deadline: bigint;
  validator: Address;
  signature: Hex;
}

/** One terminal job as seen by a hook (JobBound + JobOutcome + core + evaluator events). */
export interface OutcomeRecord {
  hook: Address;
  jobId: bigint;
  agentId: bigint;
  terminalStatus: JobStatus;
  scored: boolean;
  value: bigint;
  feedbackHash: Hex;
  settledAt: bigint;
  client: Address;
  provider: Address;
  evaluator: Address;
  /** Validator that signed the verdict (SignedVerdictEvaluator), if any. */
  validator?: Address;
  token: Address;
  budget: bigint;
  /** Self human nullifier of the client, when resolvable (STRICT). */
  clientHuman?: bigint;
  feedbackFailed: boolean;
  outcomeTx: Hex;
}

export interface VerifiedReputation {
  agentId: bigint;
  /** Scored jobs (escrow-backed, above minFeedbackBudget, bound agent). */
  jobs: number;
  successes: number;
  failures: number;
  successRate: number | null;
  /** Sum of scored budgets per token (base units). */
  volume: Record<string, bigint>;
  uniqueCounterparties: number;
  uniqueHumans: number | null;
  uniqueEvaluators: number;
  lastJobAt: bigint | null;
  confidence: number;
  confidenceBasis: "uniqueHumans" | "uniqueCounterparties";
  /** Registry writes that failed (e.g. operator dodge); still counted above. */
  feedbackFailures: number;
  indicators: CollusionIndicators;
  formula: string;
}

export interface CollusionIndicators {
  /** Share of scored jobs decided by the single most frequent evaluator/validator (0..1). */
  evaluatorConcentration: number;
  /** Share of scored jobs paid by the single most frequent counterparty (0..1). */
  topCounterpartyShare: number;
  /** Counterparties that were also paid by this provider's wallet as a client (reciprocal pairs). */
  reciprocalCounterparties: Address[];
  /** Max scored jobs within any 1-hour window. */
  maxJobsPerHour: number;
}
