/**
 * Collects every ERC-8004 NewFeedback event from the Celo Reputation Registry (read-only) into data/feedback.json.
 * Source: the Celo Blockscout Etherscan-compatible logs API first (pages of up to 1000 logs, advancing by block,
 * de-duplicated by (tx, logIndex)). When its public rate limit stops us, the rest is scanned over JSON-RPC in
 * 5000-block chunks (Forno caps eth_getLogs ranges at about that), several chunks in parallel. RPC-scanned entries
 * get an approximate time from 1-second Celo L2 blocks (marked timeApprox).
 *
 *   npx tsx apps/explorer/src/collect.ts [--chain 42220|11142220] [--out apps/explorer/data/feedback-42220.json]
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { createPublicClient, decodeEventLog, http, type Hex } from "viem";
import { celo, celoSepolia } from "viem/chains";
import { erc8004ReputationExtraAbi } from "@agentescrow/sdk";
import type { RawFeedback } from "./model.js";

const argv = process.argv.slice(2);
const arg = (k: string) => (argv.includes(`--${k}`) ? argv[argv.indexOf(`--${k}`) + 1] : undefined);
const chainId = Number(arg("chain") ?? 42220);
const NET = {
  42220: { api: "https://celo.blockscout.com/api", registry: "0x8004BAa17C55a88189AE136b182e5fdA19dE9b63", fromBlock: 58396729 },
  11142220: { api: "https://celo-sepolia.blockscout.com/api", registry: "0x8004B663056A597Dffe9eCcC1965A193B7388713", fromBlock: 0 },
}[chainId];
if (!NET) throw new Error(`unsupported chain ${chainId}`);
const TOPIC0 = "0x6a4a61743519c9d648a14e6493f47dbe3ff1aa29e7785c96c8326a205e58febc"; // keccak256 of the NewFeedback signature

interface ApiLog {
  address: string;
  topics: (string | null)[];
  data: Hex;
  blockNumber: Hex;
  timeStamp: Hex;
  transactionHash: Hex;
  logIndex: Hex;
}

async function page(fromBlock: number): Promise<ApiLog[]> {
  const url = `${NET!.api}?module=logs&action=getLogs&fromBlock=${fromBlock}&toBlock=latest&address=${NET!.registry}&topic0=${TOPIC0}`;
  for (let attempt = 1; ; attempt++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(60_000) });
      const j = (await r.json()) as { status: string; message: string; result: ApiLog[] | null };
      if (j.status === "1") return j.result ?? [];
      if (j.message?.toLowerCase().includes("no logs")) return [];
      throw new Error(`${j.status} ${j.message}`);
    } catch (e) {
      if (attempt >= 8) throw e;
      const limited = String((e as Error).message).toLowerCase().includes("too many");
      await new Promise((res) => setTimeout(res, (limited ? 10_000 : 2000) * attempt));
    }
  }
}

function push(a: { agentId: bigint; clientAddress: string; feedbackIndex: bigint; value: bigint; valueDecimals: number; tag1: string; tag2: string; endpoint: string; feedbackURI: string; feedbackHash: Hex }, block: number, time: number, tx: Hex, timeApprox = false) {
  out.push({
    agentId: a.agentId.toString(),
    client: a.clientAddress.toLowerCase(),
    index: a.feedbackIndex.toString(),
    value: a.value.toString(),
    decimals: a.valueDecimals,
    tag1: a.tag1,
    tag2: a.tag2,
    hasUri: a.feedbackURI.length > 0,
    hasHash: a.feedbackHash !== `0x${"0".repeat(64)}`,
    block,
    time,
    tx,
    ...(timeApprox ? { timeApprox: true } : {}),
  });
}

const seen = new Set<string>();
const out: RawFeedback[] = [];
let from = NET.fromBlock;
let blockscoutDone = false;
for (;;) {
  let logs: ApiLog[];
  try {
    logs = await page(from);
  } catch (e) {
    process.stderr.write(`\nBlockscout stopped at block ${from} (${(e as Error).message}); switching to JSON-RPC\n`);
    break;
  }
  let added = 0;
  for (const l of logs) {
    const k = `${l.transactionHash}:${Number(l.logIndex)}`;
    if (seen.has(k)) continue;
    seen.add(k);
    const ev = decodeEventLog({ abi: erc8004ReputationExtraAbi, data: l.data, topics: l.topics.filter(Boolean) as [Hex, ...Hex[]], eventName: "NewFeedback" });
    const a = ev.args as unknown as { agentId: bigint; clientAddress: string; feedbackIndex: bigint; value: bigint; valueDecimals: number; tag1: string; tag2: string; endpoint: string; feedbackURI: string; feedbackHash: Hex };
    push(a, Number(l.blockNumber), Number(l.timeStamp), l.transactionHash);
    added++;
  }
  const last = logs.length ? Number(logs[logs.length - 1]!.blockNumber) : from;
  process.stderr.write(`\rblocks from ${from}: +${added} (total ${out.length})   `);
  if (logs.length < 1000) {
    blockscoutDone = true;
    break;
  }
  await new Promise((res) => setTimeout(res, 1500)); // stay under the public API rate limit
  // A full page may end mid-block, so restart at its last block; duplicates are skipped above.
  if (added === 0) from = last + 1;
  else from = last;
}
if (!blockscoutDone) await rpcScan(BigInt(from));

async function rpcScan(start: bigint) {
  const chain = chainId === 42220 ? celo : celoSepolia;
  const client = createPublicClient({ chain, transport: http(arg("rpc") ?? chain.rpcUrls.default.http[0], { retryCount: 6, retryDelay: 1500 }) });
  const head = await client.getBlock();
  const event = erc8004ReputationExtraAbi.find((x) => x.type === "event" && x.name === "NewFeedback")!;
  const CHUNK = 5000n;
  const ranges: [bigint, bigint][] = [];
  for (let b = start; b <= head.number; b += CHUNK) ranges.push([b, b + CHUNK - 1n > head.number ? head.number : b + CHUNK - 1n]);
  let done = 0;
  const worker = async () => {
    for (let r = ranges.shift(); r; r = ranges.shift()) {
      const logs = await client.getLogs({ address: NET!.registry as Hex, event: event as never, fromBlock: r[0], toBlock: r[1] });
      for (const l of logs as unknown as Array<{ args: Parameters<typeof push>[0]; blockNumber: bigint; transactionHash: Hex; logIndex: number }>) {
        const k = `${l.transactionHash}:${l.logIndex}`;
        if (seen.has(k)) continue;
        seen.add(k);
        const time = Number(head.timestamp) - Number(head.number - l.blockNumber); // ~1s blocks on Celo L2
        push(l.args, Number(l.blockNumber), time, l.transactionHash, true);
      }
      if (++done % 100 === 0) process.stderr.write(`\rrpc chunks ${done}, total ${out.length}   `);
    }
  };
  await Promise.all(Array.from({ length: Number(arg("concurrency") ?? 6) }, worker));
  out.sort((a, b) => a.block - b.block);
}

const file = arg("out") ?? `apps/explorer/data/feedback-${chainId}.json`;
mkdirSync(dirname(file), { recursive: true });
writeFileSync(file, JSON.stringify({ chainId, registry: NET.registry, collectedAt: new Date().toISOString(), source: NET.api, count: out.length, feedback: out }) + "\n");
console.error(`\nwrote ${out.length} feedback events to ${file}`);
