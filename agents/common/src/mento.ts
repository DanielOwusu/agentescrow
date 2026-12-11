/**
 * Mento FX rate snapshots: the product the reference provider sells and the reference validator checks.
 *
 * Data source: Mento SortedOracles on Celo mainnet. `medianRate(token)` returns (numerator, denominator),
 * with denominator 1e24. The value is units of the stable token per 1 CELO. Addresses were resolved through
 * the Celo Registry (0x…ce10) and checked onchain (docs/evidence.md).
 *
 * The snapshot is plain JSON. Its keccak256 (over the exact UTF-8 bytes) is the ERC-8183 deliverable hash.
 */
import { parseAbi, type Address, type PublicClient } from "viem";

export const MENTO_MAINNET = {
  chainId: 42220,
  sortedOracles: "0xefB84935239dAcdecF7c5bA76d8dE40b077B7b33" as Address,
  tokens: {
    USDm: "0x765DE816845861e75A25fCA122bb6898B8B1282a" as Address,
    EURm: "0xD8763CBa276a3738E6DE85b4b3bF5FDed6D6cA73" as Address,
    BRLm: "0xe8537a3d056DA446677B9E9d6c5dB704EaAb4787" as Address,
  },
} as const;

export type RateSymbol = keyof typeof MENTO_MAINNET.tokens;
export const RATE_SYMBOLS = Object.keys(MENTO_MAINNET.tokens) as RateSymbol[];

export const sortedOraclesAbi = parseAbi([
  "function medianRate(address token) view returns (uint256 numerator, uint256 denominator)",
  "function medianTimestamp(address token) view returns (uint256)",
]);

export const SNAPSHOT_SCHEMA = "agentescrow/mento-rates-v1";

export interface OracleReading {
  numerator: bigint;
  denominator: bigint;
  reportedAt: bigint;
}

/** Anything that can read the oracle (a real chain reader, or a stub in tests). */
export interface RateReader {
  blockNumber(): Promise<bigint>;
  read(symbol: RateSymbol): Promise<OracleReading>;
}

export function chainRateReader(client: PublicClient): RateReader {
  return {
    blockNumber: () => client.getBlockNumber(),
    async read(symbol) {
      const token = MENTO_MAINNET.tokens[symbol];
      const [[numerator, denominator], reportedAt] = await Promise.all([
        client.readContract({ address: MENTO_MAINNET.sortedOracles, abi: sortedOraclesAbi, functionName: "medianRate", args: [token] }),
        client.readContract({ address: MENTO_MAINNET.sortedOracles, abi: sortedOraclesAbi, functionName: "medianTimestamp", args: [token] }),
      ]);
      if (denominator === 0n) throw new Error(`oracle has no rate for ${symbol}`);
      return { numerator, denominator, reportedAt };
    },
  };
}

export interface SnapshotRate {
  symbol: RateSymbol;
  token: Address;
  numerator: string;
  denominator: string;
  perCelo: string;
  reportedAt: number;
}

export interface RateSnapshot {
  schema: typeof SNAPSHOT_SCHEMA;
  job: { chainId: number; core: Address; jobId: string };
  source: { chainId: number; sortedOracles: Address; blockNumber: string };
  rates: SnapshotRate[];
  /** Units of the symbol's currency per 1 USD, derived from the same readings: rate(X) / rate(USDm). */
  perUsd: Record<string, string>;
  producedAt: number;
}

/** Job descriptions look like "rates:USDm,EURm". Returns null if the job is not a rates request we can serve. */
export function parseRatesRequest(description: string): RateSymbol[] | null {
  const m = /^rates:([A-Za-z,\s]+)$/.exec(description.trim());
  if (!m) return null;
  const syms = [...new Set(m[1]!.split(",").map((s) => s.trim()).filter(Boolean))];
  if (syms.length === 0 || !syms.every((s): s is RateSymbol => (RATE_SYMBOLS as string[]).includes(s))) return null;
  return syms;
}

export function ratesRequest(symbols: RateSymbol[]): string {
  return `rates:${symbols.join(",")}`;
}

/** Fixed-point decimal string of n/d with `places` decimals (floor). */
export function ratio(n: bigint, d: bigint, places: number): string {
  const scale = 10n ** BigInt(places);
  const q = (n * scale) / d;
  const s = q.toString().padStart(places + 1, "0");
  return `${s.slice(0, -places)}.${s.slice(-places)}`;
}

export async function buildSnapshot(
  reader: RateReader,
  job: { chainId: number; core: Address; jobId: bigint },
  symbols: RateSymbol[],
  now: number = Math.floor(Date.now() / 1000),
): Promise<{ snapshot: RateSnapshot; body: string }> {
  const withUsd = symbols.includes("USDm") ? symbols : [...symbols, "USDm" as const];
  const blockNumber = await reader.blockNumber();
  const readings = new Map<RateSymbol, OracleReading>();
  for (const s of withUsd) readings.set(s, await reader.read(s));
  // USDm is always included so the perUsd values can be recomputed from the snapshot alone.
  const rates: SnapshotRate[] = withUsd.map((symbol) => {
    const r = readings.get(symbol)!;
    return {
      symbol,
      token: MENTO_MAINNET.tokens[symbol],
      numerator: r.numerator.toString(),
      denominator: r.denominator.toString(),
      perCelo: ratio(r.numerator, r.denominator, 8),
      reportedAt: Number(r.reportedAt),
    };
  });
  const snapshot: RateSnapshot = {
    schema: SNAPSHOT_SCHEMA,
    job: { chainId: job.chainId, core: job.core, jobId: job.jobId.toString() },
    source: { chainId: MENTO_MAINNET.chainId, sortedOracles: MENTO_MAINNET.sortedOracles, blockNumber: blockNumber.toString() },
    rates,
    perUsd: perUsd(symbols, readings),
    producedAt: now,
  };
  return { snapshot, body: JSON.stringify(snapshot) };
}

function perUsd(symbols: RateSymbol[], readings: Map<RateSymbol, Pick<OracleReading, "numerator" | "denominator">>): Record<string, string> {
  const usd = readings.get("USDm")!;
  const out: Record<string, string> = {};
  for (const s of symbols) {
    if (s === "USDm") continue;
    const r = readings.get(s)!;
    // (r.n / r.d) / (usd.n / usd.d)
    out[s] = ratio(r.numerator * usd.denominator, r.denominator * usd.numerator, 6);
  }
  return out;
}

export interface SnapshotPolicy {
  /** Max relative drift vs the oracle's current median when the oracle has updated since (basis points). */
  toleranceBps: number;
  /** Max age of the oracle report used, in seconds. */
  maxReportAge: number;
}

/** Mento medians on mainnet were observed ~22h old (docs/evidence.md), so the default age bound is generous. */
export const DEFAULT_POLICY: SnapshotPolicy = { toleranceBps: 100, maxReportAge: 3 * 86400 };

export interface SnapshotCheck {
  ok: boolean;
  reasons: string[];
}

/**
 * Validator-side check. Never trusts the provider: re-reads every rate from the oracle and recomputes the
 * derived values from the snapshot's own numbers.
 */
export async function checkSnapshot(
  body: string,
  expect: { chainId: number; core: Address; jobId: bigint; symbols: RateSymbol[] | null },
  reader: RateReader,
  policy: SnapshotPolicy = DEFAULT_POLICY,
  now: number = Math.floor(Date.now() / 1000),
): Promise<SnapshotCheck> {
  const reasons: string[] = [];
  let s: RateSnapshot;
  try {
    s = JSON.parse(body) as RateSnapshot;
  } catch {
    return { ok: false, reasons: ["not-json"] };
  }
  if (s.schema !== SNAPSHOT_SCHEMA) reasons.push("wrong-schema");
  if (s.job?.chainId !== expect.chainId || s.job?.core?.toLowerCase() !== expect.core.toLowerCase() || s.job?.jobId !== expect.jobId.toString()) {
    reasons.push("wrong-job"); // a snapshot made for another job cannot be replayed
  }
  if (s.source?.sortedOracles?.toLowerCase() !== MENTO_MAINNET.sortedOracles.toLowerCase() || s.source?.chainId !== MENTO_MAINNET.chainId) {
    reasons.push("wrong-source");
  }
  if (!Array.isArray(s.rates)) return { ok: false, reasons: [...reasons, "no-rates"] };
  const got = s.rates.map((r) => r.symbol);
  const allowed = expect.symbols ? new Set<string>([...expect.symbols, "USDm"]) : null;
  if (new Set(got).size !== got.length || (allowed && (!expect.symbols!.every((x) => got.includes(x)) || got.some((x) => !allowed.has(x))))) {
    reasons.push("wrong-symbols");
  }
  if (!got.includes("USDm")) reasons.push("missing-USDm");
  const readings = new Map<RateSymbol, { numerator: bigint; denominator: bigint }>();
  for (const r of s.rates) {
    if (!(RATE_SYMBOLS as string[]).includes(r.symbol) || r.token?.toLowerCase() !== MENTO_MAINNET.tokens[r.symbol].toLowerCase()) {
      reasons.push(`unknown-rate:${r.symbol}`);
      continue;
    }
    let n: bigint, d: bigint;
    try {
      n = BigInt(r.numerator);
      d = BigInt(r.denominator);
    } catch {
      reasons.push(`bad-number:${r.symbol}`);
      continue;
    }
    if (d === 0n) {
      reasons.push(`bad-number:${r.symbol}`);
      continue;
    }
    readings.set(r.symbol, { numerator: n, denominator: d });
    if (r.perCelo !== ratio(n, d, 8)) reasons.push(`inconsistent-perCelo:${r.symbol}`);
    if (now - r.reportedAt > policy.maxReportAge) reasons.push(`stale:${r.symbol}`);
    const live = await reader.read(r.symbol);
    if (BigInt(r.reportedAt) === live.reportedAt) {
      if (n * live.denominator !== live.numerator * d) reasons.push(`mismatch:${r.symbol}`);
    } else if (BigInt(r.reportedAt) > live.reportedAt) {
      reasons.push(`future-report:${r.symbol}`);
    } else {
      // Oracle moved on since the snapshot. Accept small drift only.
      const a = n * live.denominator;
      const b = live.numerator * d;
      const diff = a > b ? a - b : b - a;
      if (diff * 10_000n > b * BigInt(policy.toleranceBps)) reasons.push(`drift:${r.symbol}`);
    }
  }
  // perUsd must be exactly what the snapshot's own readings give.
  if (readings.has("USDm")) {
    const want = perUsd(s.rates.map((r) => r.symbol).filter((x) => readings.has(x)), readings);
    if (JSON.stringify(sortKeys(s.perUsd ?? {})) !== JSON.stringify(sortKeys(want))) reasons.push("inconsistent-perUsd");
  }
  return { ok: reasons.length === 0, reasons };
}

function sortKeys(o: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));
}
