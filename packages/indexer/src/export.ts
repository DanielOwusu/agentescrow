/**
 * Static receipts site (published on GitHub Pages by .github/workflows/pages.yml).
 *
 *   npx tsx packages/indexer/src/export.ts --out site [--deployments contracts/deployments] [--reuse https://<pages-url>]
 *
 * For every chain in contracts/deployments/*.json (local chain 31337 excluded), writes:
 *   receipts/<core lowercase>/<jobId>.json   the exact path the hook puts in feedbackURI onchain
 *   <chainId>/jobs.json                       all terminal outcomes
 *   index.html                                evidence page with Blockscout and receipt links
 *
 * Receipts are deterministic from chain data, so a terminal job's receipt never changes. With --reuse, receipts
 * already published at that URL are fetched instead of rebuilt, but only if their hash matches the onchain outcome.
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createPublicClient, http, type Chain } from "viem";
import { celo, celoSepolia } from "viem/chains";
import { AgentEscrow, deploymentFromJson, type DeploymentJson, type OutcomeRecord, type Receipt } from "@agentescrow/sdk";

const argv = process.argv.slice(2);
const arg = (k: string) => (argv.includes(`--${k}`) ? argv[argv.indexOf(`--${k}`) + 1] : undefined);
const out = arg("out") ?? "site";
const depDir = arg("deployments") ?? "contracts/deployments";
const reuse = arg("reuse")?.replace(/\/$/, "");

const STATUS = ["Open", "Funded", "Submitted", "Completed", "Rejected", "Expired"];
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const big = (_k: string, v: unknown) => (typeof v === "bigint" ? v.toString() : v);
const write = (path: string, body: string) => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, body);
};

async function previous(core: string, jobId: bigint, o: OutcomeRecord): Promise<Receipt | null> {
  if (!reuse) return null;
  try {
    const r = await fetch(`${reuse}/receipts/${core}/${jobId}.json`);
    if (!r.ok) return null;
    const j = (await r.json()) as Receipt;
    return j.feedbackHash === o.feedbackHash && j.jobId === jobId.toString() ? j : null;
  } catch {
    return null;
  }
}

interface Section {
  chainId: number;
  name: string;
  explorer: string;
  core: string;
  rows: { o: OutcomeRecord; receipt: Receipt | null; error?: string }[];
}

const sections: Section[] = [];
for (const f of readdirSync(depDir).filter((x) => /^\d+\.json$/.test(x) && x !== "31337.json")) {
  const json = JSON.parse(readFileSync(join(depDir, f), "utf8")) as DeploymentJson;
  const dep = deploymentFromJson(json);
  const chain: Chain = dep.chainId === 42220 ? celo : celoSepolia;
  const rpc = dep.chainId === 42220 ? process.env.CELO_RPC_URL : process.env.CELO_SEPOLIA_RPC_URL;
  const publicClient = createPublicClient({ chain, transport: http(rpc ?? chain.rpcUrls.default.http[0], { retryCount: 5 }) });
  const ae = new AgentEscrow({ publicClient, deployment: dep });
  const core = dep.core.toLowerCase();
  const outcomes = await ae.getOutcomes();
  const rows: Section["rows"] = [];
  for (const o of outcomes) {
    try {
      const receipt = (await previous(core, o.jobId, o)) ?? (await ae.buildReceipt(o.jobId));
      write(join(out, "receipts", core, `${o.jobId}.json`), JSON.stringify(receipt, big, 2) + "\n");
      rows.push({ o, receipt });
    } catch (e) {
      rows.push({ o, receipt: null, error: (e as Error).message });
    }
  }
  write(join(out, String(dep.chainId), "jobs.json"), JSON.stringify(outcomes, big, 2) + "\n");
  sections.push({
    chainId: dep.chainId,
    name: dep.chainId === 42220 ? "Celo mainnet" : "Celo Sepolia (testnet)",
    explorer: dep.chainId === 42220 ? "https://celo.blockscout.com" : "https://celo-sepolia.blockscout.com",
    core,
    rows,
  });
  console.log(`chain ${dep.chainId}: ${rows.length} outcomes, ${rows.filter((r) => r.receipt).length} receipts`);
}
sections.sort((a, b) => (a.chainId === 42220 ? -1 : b.chainId === 42220 ? 1 : 0));

const table = (s: Section) =>
  s.rows.length === 0
    ? `<p class="muted">No settled jobs yet.</p>`
    : `<table><tr><th>Job</th><th>Agent</th><th>Outcome</th><th>Scored</th><th>Budget (USD)</th><th>Outcome tx</th><th>Receipt</th></tr>
${s.rows
  .map(
    ({ o, receipt, error }) =>
      `<tr><td>${o.jobId}</td><td>${o.agentId}</td><td>${STATUS[o.terminalStatus] ?? o.terminalStatus}</td><td>${o.scored ? "yes" : "no"}</td>` +
      `<td>${(Number(o.budget) / 1e6).toFixed(2)}</td><td><a href="${s.explorer}/tx/${o.outcomeTx}">${o.outcomeTx.slice(0, 10)}…</a></td>` +
      `<td>${receipt ? `<a href="receipts/${s.core}/${o.jobId}.json">json</a>` : `<span class="muted">${esc(error ?? "n/a").slice(0, 60)}</span>`}</td></tr>`,
  )
  .join("\n")}</table>`;

write(
  join(out, "index.html"),
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>AgentEscrow receipts</title>
<style>body{font:15px/1.5 system-ui,sans-serif;max-width:1000px;margin:0 auto;padding:28px 18px;color:#1b1f23}
table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}td,th{border-bottom:1px solid #e3e6ea;padding:6px 8px;text-align:left}
th{color:#5b6470}.muted{color:#5b6470}a{color:#0a7a5c}code{font-size:13px}</style></head><body>
<h1>AgentEscrow receipts</h1>
<p>Every settled AgentEscrow job has a receipt here, at the exact URL the hook wrote onchain into its ERC-8004 feedback.
A receipt is a convenience copy. It is recomputed from chain data, and its <code>feedbackHash</code> must equal the one emitted onchain.
Don't trust this page: run <code>npx -y @agentescrow/cli verify &lt;jobId&gt;</code>.</p>
${sections.map((s) => `<h2>${s.name}</h2><p class="muted">Core <a href="${s.explorer}/address/${s.core}"><code>${s.core}</code></a></p>${table(s)}`).join("\n")}
<p class="muted">Source: <a href="https://github.com/DanielOwusu/agentescrow">github.com/DanielOwusu/agentescrow</a>. Updated ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC.</p>
</body></html>
`,
);
write(join(out, ".nojekyll"), "");
console.log(`wrote ${out}/`);
