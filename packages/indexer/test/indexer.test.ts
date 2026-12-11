import { describe, expect, it } from "vitest";
import type { Address } from "viem";
import { JobStatus, type OutcomeRecord } from "@agentescrow/sdk";
import { Store } from "../src/store.js";
import { evidencePage } from "../src/app.js";

const o: OutcomeRecord = {
  hook: "0x00000000000000000000000000000000000000aa",
  jobId: 3n,
  agentId: 9n,
  terminalStatus: JobStatus.Completed,
  scored: true,
  value: 100n,
  feedbackHash: `0x${"ab".repeat(32)}`,
  settledAt: 1234n,
  client: "0x0000000000000000000000000000000000000001",
  provider: "0x0000000000000000000000000000000000000002",
  evaluator: "0x0000000000000000000000000000000000000003",
  validator: "0x0000000000000000000000000000000000000004",
  token: "0xcebA9300f2b948710d2653dD7B07f33A8B32118C" as Address,
  budget: 2_500_000n,
  clientHuman: 77n,
  feedbackFailed: false,
  outcomeTx: `0x${"cd".repeat(32)}`,
};

describe("Store", () => {
  it("round-trips outcomes losslessly (bigints, optional fields)", () => {
    const s = new Store();
    s.upsertOutcomes([o, { ...o, jobId: 4n, validator: undefined, clientHuman: undefined }]);
    const rows = s.outcomes();
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.jobId === 3n)).toEqual(o);
    expect(rows.find((r) => r.jobId === 4n)?.validator).toBeUndefined();
  });

  it("upsert is idempotent per (hook, jobId)", () => {
    const s = new Store();
    s.upsertOutcomes([o]);
    s.upsertOutcomes([o]);
    expect(s.outcomes()).toHaveLength(1);
  });

  it("stores receipts and meta", () => {
    const s = new Store();
    s.putReceipt("0xABC", "3", '{"a":1}');
    expect(s.getReceipt("0xabc", "3")).toBe('{"a":1}');
    s.setMeta("lastBlock", "10");
    expect(s.getMeta("lastBlock")).toBe("10");
  });
});

describe("evidencePage", () => {
  it("renders rows with receipt and tx links", () => {
    const html = evidencePage([o], "0xcore", "https://celo.blockscout.com");
    expect(html).toContain("/receipts/0xcore/3.json");
    expect(html).toContain("https://celo.blockscout.com/tx/0xcdcd");
    expect(html).toContain("2.50");
  });
});
