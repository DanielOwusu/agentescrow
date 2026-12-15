import { describe, expect, it } from "vitest";
import type { Address } from "viem";
import { AgentEscrow } from "../src/index.js";

const A = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Address;

/**
 * Regression for E36: Forno rejects eth_getLogs ranges above its limit, so a single
 * "deployment block → latest" query breaks once a deployment is about a day old.
 */
function fakeClient(opts: { head: bigint; createdAt: bigint; outcomeAt?: bigint; maxRange: bigint }) {
  const calls: { from: bigint; to: bigint; event?: string }[] = [];
  const client = {
    getBlockNumber: async () => opts.head,
    getLogs: async (q: { fromBlock: bigint; toBlock: bigint; event?: { name: string } }) => {
      if (q.toBlock - q.fromBlock + 1n > opts.maxRange) throw new Error("query exceeds range, retry smaller");
      calls.push({ from: q.fromBlock, to: q.toBlock, event: q.event?.name });
      const inRange = (b?: bigint) => b !== undefined && b >= q.fromBlock && b <= q.toBlock;
      if (q.event?.name === "JobCreated" && inRange(opts.createdAt)) return [{ blockNumber: opts.createdAt }];
      if (q.event?.name === "JobOutcome" && inRange(opts.outcomeAt)) return [{ blockNumber: opts.outcomeAt }];
      return [];
    },
  };
  return { client, calls };
}

const deployment = {
  chainId: 42220,
  core: A(1),
  strictHook: A(2),
  openHook: A(3),
  evaluator: A(4),
  identityRegistry: A(5),
  reputationRegistry: A(6),
  selfRegistry: A(7),
  tokens: [],
  deployedAtBlock: 1_000_000n,
} as never;

describe("findJobWindow", () => {
  it("finds a job's block window in chunks that respect the RPC's range limit", async () => {
    const { client, calls } = fakeClient({ head: 1_300_000n, createdAt: 1_250_123n, outcomeAt: 1_250_900n, maxRange: 5_000n });
    const ae = new AgentEscrow({ publicClient: client as never, deployment });
    expect(await ae.findJobWindow(9n)).toEqual({ fromBlock: 1_250_123n, toBlock: 1_250_900n });
    expect(calls.every((c) => c.to - c.from + 1n <= 5_000n)).toBe(true);
    // searched backwards from the head, so a recent job needs only a few requests, not the whole history
    expect(calls.length).toBeLessThan(30);
  });

  it("ends the window at the head when the job has no outcome yet", async () => {
    const { client } = fakeClient({ head: 1_020_000n, createdAt: 1_000_010n, maxRange: 5_000n });
    const ae = new AgentEscrow({ publicClient: client as never, deployment });
    expect(await ae.findJobWindow(1n)).toEqual({ fromBlock: 1_000_010n, toBlock: 1_020_000n });
  });

  it("throws a clear error for a job that was never created", async () => {
    const { client } = fakeClient({ head: 1_020_000n, createdAt: 0n, maxRange: 5_000n });
    const ae = new AgentEscrow({ publicClient: client as never, deployment });
    await expect(ae.findJobWindow(77n)).rejects.toThrow(/JobCreated not found/);
  });
});

describe("load-balanced RPC lag", () => {
  it("retries a log query that a lagging node rejects as out of range (E43)", async () => {
    const { client, calls } = fakeClient({ head: 1_010_000n, createdAt: 1_009_000n, outcomeAt: 1_009_500n, maxRange: 5_000n });
    let failuresLeft = 2;
    const inner = client.getLogs;
    client.getLogs = async (q) => {
      if (failuresLeft-- > 0) throw new Error("RPC Request failed. Details: block is out of range");
      return inner(q);
    };
    const ae = new AgentEscrow({ publicClient: client as never, deployment, retryDelayMs: 1 });
    expect(await ae.findJobWindow(5n)).toEqual({ fromBlock: 1_009_000n, toBlock: 1_009_500n });
    expect(calls.length).toBeGreaterThan(0);
  });

  it("does not retry other errors", async () => {
    const { client } = fakeClient({ head: 1_010_000n, createdAt: 1_009_000n, maxRange: 5_000n });
    let n = 0;
    client.getLogs = async () => {
      n++;
      throw new Error("execution reverted");
    };
    const ae = new AgentEscrow({ publicClient: client as never, deployment, retryDelayMs: 1 });
    await expect(ae.findJobWindow(5n)).rejects.toThrow(/execution reverted/);
    expect(n).toBeLessThanOrEqual(6); // one try per chunk in the first parallel batch, no retries
  });
});

