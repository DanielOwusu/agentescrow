import { describe, expect, it } from "vitest";
import type { Address } from "viem";
import {
  JobStatus,
  addressToAgentKey,
  buildRegistrationFile,
  capabilitiesOf,
  computeReceiptHash,
  scoreReputation,
  toReason,
  type OutcomeRecord,
} from "../src/index.js";

const A = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Address;
const USDC = "0xcebA9300f2b948710d2653dD7B07f33A8B32118C" as Address;
const HOOK = A(0xabc);

describe("computeReceiptHash", () => {
  it("matches Solidity abi.encode + keccak256 (reference computed with cast)", () => {
    const h = computeReceiptHash({
      core: "0x1111111111111111111111111111111111111111",
      jobId: 7n,
      client: "0x2222222222222222222222222222222222222222",
      provider: "0x3333333333333333333333333333333333333333",
      evaluator: "0x4444444444444444444444444444444444444444",
      token: USDC,
      budget: 5_000_000n,
      deliverable: `0x${"ab".repeat(32)}`,
      terminalStatus: JobStatus.Completed,
      settledAt: 1797000000n,
    });
    expect(h).toBe("0x0eed0398f5a97dbf47bd6d3ff914683aa76b2ad7f1a2c03ac7a565256971be74");
  });
});

function outcome(p: Partial<OutcomeRecord>): OutcomeRecord {
  return {
    hook: HOOK,
    jobId: 1n,
    agentId: 42n,
    terminalStatus: JobStatus.Completed,
    scored: true,
    value: 100n,
    feedbackHash: `0x${"00".repeat(32)}`,
    settledAt: 1_000n,
    client: A(1),
    provider: A(100),
    evaluator: A(200),
    token: USDC,
    budget: 1_000_000n,
    feedbackFailed: false,
    outcomeTx: `0x${"11".repeat(32)}`,
    ...p,
  };
}

describe("scoreReputation", () => {
  it("no history: zero confidence, null success rate", () => {
    const r = scoreReputation(42n, []);
    expect(r.jobs).toBe(0);
    expect(r.successRate).toBeNull();
    expect(r.confidence).toBe(0);
  });

  it("ignores unscored outcomes and other agents", () => {
    const r = scoreReputation(42n, [outcome({ scored: false }), outcome({ agentId: 7n })]);
    expect(r.jobs).toBe(0);
  });

  it("two colluding humans cap confidence at 0.4 no matter how many jobs (threat model T7)", () => {
    const jobs = Array.from({ length: 50 }, (_, i) =>
      outcome({ jobId: BigInt(i), client: A(1 + (i % 2)), clientHuman: BigInt(1 + (i % 2)), settledAt: BigInt(i * 7200) }),
    );
    const r = scoreReputation(42n, jobs);
    expect(r.jobs).toBe(50);
    expect(r.uniqueHumans).toBe(2);
    expect(r.confidence).toBeCloseTo(0.4);
    expect(r.confidenceBasis).toBe("uniqueHumans");
  });

  it("many addresses, one human: humans decide, not addresses", () => {
    const jobs = Array.from({ length: 10 }, (_, i) => outcome({ jobId: BigInt(i), client: A(1 + i), clientHuman: 9n }));
    const r = scoreReputation(42n, jobs);
    expect(r.uniqueCounterparties).toBe(10);
    expect(r.uniqueHumans).toBe(1);
    expect(r.confidence).toBeCloseTo(0.2);
  });

  it("falls back to unique counterparties when humans are unknown (OPEN mode)", () => {
    const jobs = Array.from({ length: 6 }, (_, i) => outcome({ jobId: BigInt(i), client: A(1 + i) }));
    const r = scoreReputation(42n, jobs);
    expect(r.uniqueHumans).toBeNull();
    expect(r.confidenceBasis).toBe("uniqueCounterparties");
    expect(r.confidence).toBe(1);
  });

  it("success rate, volume, failed registry writes still counted", () => {
    const r = scoreReputation(42n, [
      outcome({ jobId: 1n, budget: 2_000_000n }),
      outcome({ jobId: 2n, terminalStatus: JobStatus.Rejected, value: 0n, feedbackFailed: true, budget: 3_000_000n }),
    ]);
    expect(r.successRate).toBe(0.5);
    expect(r.failures).toBe(1);
    expect(r.feedbackFailures).toBe(1);
    expect(r.volume[USDC.toLowerCase()]).toBe(5_000_000n);
  });

  it("collusion indicators: evaluator concentration, top counterparty, bursts, reciprocal pairs", () => {
    const mine = [
      outcome({ jobId: 1n, client: A(1), evaluator: A(200), settledAt: 0n }),
      outcome({ jobId: 2n, client: A(1), evaluator: A(200), settledAt: 10n }),
      outcome({ jobId: 3n, client: A(2), evaluator: A(201), validator: A(300), settledAt: 20n }),
    ];
    // provider A(100) paid its own client A(1) for a job: reciprocal pair
    const other = outcome({ jobId: 9n, agentId: 77n, client: A(100), provider: A(1) });
    const r = scoreReputation(42n, mine, [...mine, other]);
    expect(r.indicators.evaluatorConcentration).toBeCloseTo(2 / 3);
    expect(r.indicators.topCounterpartyShare).toBeCloseTo(2 / 3);
    expect(r.indicators.maxJobsPerHour).toBe(3);
    expect(r.indicators.reciprocalCounterparties).toEqual([A(1)]);
    expect(r.uniqueEvaluators).toBe(2); // A(200) and validator A(300)
  });
});

describe("helpers", () => {
  it("addressToAgentKey matches bytes32(uint256(uint160(addr)))", () => {
    expect(addressToAgentKey("0x00000000000000000000000000000000000000Ab")).toBe(`0x${"0".repeat(62)}ab`);
  });

  it("toReason passes through bytes32 and hashes strings", () => {
    const b = `0x${"12".repeat(32)}` as const;
    expect(toReason(b)).toBe(b);
    expect(toReason("")).toBe(`0x${"0".repeat(64)}`);
    expect(toReason("ok")).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it("buildRegistrationFile follows ERC-8004 registration-v1 and adds an agentescrow service", () => {
    const f = buildRegistrationFile({
      name: "provider-rates",
      description: "Signed Mento FX rate snapshots",
      chainId: 42220,
      identityRegistry: "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432",
      agentId: 12,
      agentEscrow: { core: A(1), hook: A(2), capabilities: ["rates"], quoteEndpoint: "https://p.example/quote" },
    });
    expect(f.type).toBe("https://eips.ethereum.org/EIPS/eip-8004#registration-v1");
    expect(f.registrations[0]).toEqual({ agentId: 12, agentRegistry: "eip155:42220:0x8004A169FB4a3325136EB29fA0ceB6D2e539a432" });
    expect(capabilitiesOf(f)).toEqual(["rates"]);
  });
});
