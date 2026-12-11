import { describe, expect, it } from "vitest";
import { keccak256, toBytes, type Address } from "viem";
import { deliverableHash } from "@agentescrow/sdk";
import { buildSnapshot, checkSnapshot, parseRatesRequest, ratio, type OracleReading, type RateReader, type RateSymbol } from "../src/mento.js";

const CORE = "0x1111111111111111111111111111111111111111" as Address;
const JOB = { chainId: 11142220, core: CORE, jobId: 7n };
const NOW = 1_797_000_000;
const D = 10n ** 24n;

function stubReader(over: Partial<Record<RateSymbol, Partial<OracleReading>>> = {}): RateReader {
  const base: Record<RateSymbol, OracleReading> = {
    USDm: { numerator: 48_443_130_000_000_000_000_000n, denominator: D, reportedAt: BigInt(NOW - 3600) },
    EURm: { numerator: 45_019_822_683_171_629_000_000n, denominator: D, reportedAt: BigInt(NOW - 3600) },
    BRLm: { numerator: 279_855_970_142_614_492_000_000n, denominator: D, reportedAt: BigInt(NOW - 3600) },
  };
  return {
    blockNumber: async () => 123n,
    read: async (s) => ({ ...base[s], ...over[s] }),
  };
}

const expectFor = (symbols: RateSymbol[] | null) => ({ ...JOB, symbols });

describe("rates request", () => {
  it("parses and rejects", () => {
    expect(parseRatesRequest("rates:EURm, BRLm")).toEqual(["EURm", "BRLm"]);
    expect(parseRatesRequest("rates:XYZ")).toBeNull();
    expect(parseRatesRequest("write me a poem")).toBeNull();
  });
  it("ratio floors to fixed places", () => {
    expect(ratio(1n, 3n, 4)).toBe("0.3333");
    expect(ratio(48_443_130_000_000_000_000_000n, D, 8)).toBe("0.04844313");
  });
});

describe("snapshot round trip", () => {
  it("honest snapshot passes; hash is keccak256 of the exact bytes", async () => {
    const { snapshot, body } = await buildSnapshot(stubReader(), JOB, ["EURm"], NOW);
    expect(snapshot.rates.map((r) => r.symbol)).toEqual(["EURm", "USDm"]);
    expect(Number(snapshot.perUsd.EURm)).toBeCloseTo(0.9293, 3);
    expect(deliverableHash(body)).toBe(keccak256(toBytes(body)));
    const r = await checkSnapshot(body, expectFor(["EURm"]), stubReader(), undefined, NOW);
    expect(r).toEqual({ ok: true, reasons: [] });
  });

  it("tampered rate is caught (exact match required when the oracle report is the same)", async () => {
    const { snapshot } = await buildSnapshot(stubReader(), JOB, ["EURm"], NOW);
    snapshot.rates[0]!.numerator = (BigInt(snapshot.rates[0]!.numerator) + 1n).toString();
    const r = await checkSnapshot(JSON.stringify(snapshot), expectFor(["EURm"]), stubReader(), undefined, NOW);
    expect(r.ok).toBe(false);
    expect(r.reasons).toContain("mismatch:EURm");
  });

  it("snapshot for another job cannot be replayed", async () => {
    const { body } = await buildSnapshot(stubReader(), { ...JOB, jobId: 8n }, ["EURm"], NOW);
    const r = await checkSnapshot(body, expectFor(["EURm"]), stubReader(), undefined, NOW);
    expect(r.reasons).toContain("wrong-job");
  });

  it("oracle moved on: small drift accepted, large drift rejected", async () => {
    const { body } = await buildSnapshot(stubReader(), JOB, ["BRLm"], NOW);
    const later = BigInt(NOW - 60);
    const small = stubReader({ BRLm: { numerator: 280_000_000_000_000_000_000_000n, reportedAt: later } });
    expect((await checkSnapshot(body, expectFor(["BRLm"]), small, undefined, NOW)).ok).toBe(true);
    const big = stubReader({ BRLm: { numerator: 300_000_000_000_000_000_000_000n, reportedAt: later } });
    expect((await checkSnapshot(body, expectFor(["BRLm"]), big, undefined, NOW)).reasons).toContain("drift:BRLm");
  });

  it("stale oracle report and wrong symbols are rejected", async () => {
    const old = stubReader({ EURm: { reportedAt: BigInt(NOW - 4 * 86400) } });
    const { body } = await buildSnapshot(old, JOB, ["EURm"], NOW);
    const r = await checkSnapshot(body, expectFor(["EURm", "BRLm"]), old, undefined, NOW);
    expect(r.reasons).toEqual(expect.arrayContaining(["stale:EURm", "wrong-symbols"]));
  });

  it("inconsistent derived values are rejected", async () => {
    const { snapshot } = await buildSnapshot(stubReader(), JOB, ["EURm"], NOW);
    snapshot.perUsd.EURm = "1.000000";
    const r = await checkSnapshot(JSON.stringify(snapshot), expectFor(["EURm"]), stubReader(), undefined, NOW);
    expect(r.reasons).toContain("inconsistent-perUsd");
  });

  it("garbage is rejected without throwing", async () => {
    expect((await checkSnapshot("{not json", expectFor(null), stubReader(), undefined, NOW)).reasons).toEqual(["not-json"]);
  });
});
