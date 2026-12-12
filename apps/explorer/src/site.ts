/**
 * Builds the static Raw vs Verified explorer from collected feedback.
 *
 *   npx tsx apps/explorer/src/site.ts [--data apps/explorer/data/feedback-42220.json]
 *        [--deployment contracts/deployments/42220.json] [--out apps/explorer/dist]
 *
 * Without a deployment (AgentEscrow not yet on that chain), every entry is counted as raw, and the page says so.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { RawFeedback } from "./model.js";
import { computeStats } from "./stats.js";

const argv = process.argv.slice(2);
const arg = (k: string) => (argv.includes(`--${k}`) ? argv[argv.indexOf(`--${k}`) + 1] : undefined);
const dataPath = arg("data") ?? "apps/explorer/data/feedback-42220.json";
const outDir = arg("out") ?? "apps/explorer/dist";
const data = JSON.parse(readFileSync(dataPath, "utf8")) as { chainId: number; registry: string; collectedAt: string; feedback: RawFeedback[] };
const depPath = arg("deployment") ?? `contracts/deployments/${data.chainId}.json`;
const dep = existsSync(depPath) ? (JSON.parse(readFileSync(depPath, "utf8")) as { strictHook: string; openHook: string }) : null;
const hooks = dep ? [dep.strictHook, dep.openHook] : [];

const { summary: s, agents, topClients } = computeStats(data.feedback, hooks);
const explorer = data.chainId === 42220 ? "https://celo.blockscout.com" : "https://celo-sepolia.blockscout.com";
const identity = data.chainId === 42220 ? "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432" : "0x8004A818BFB912233c491871b3d84c89A494BD9e";
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const day = (t: number | null) => (t ? new Date(t * 1000).toISOString().slice(0, 10) : "n/a");
const esc = (x: string) => x.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const fmt = (n: number) => n.toLocaleString("en-US");

mkdirSync(outDir, { recursive: true });
writeFileSync(`${outDir}/summary.json`, JSON.stringify({ chainId: data.chainId, registry: data.registry, collectedAt: data.collectedAt, hooks, summary: s, topClients }, null, 2) + "\n");
writeFileSync(`${outDir}/agents.json`, JSON.stringify(agents) + "\n");

const headline = dep
  ? `${pct(s.escrowBackedShare)} of ERC-8004 feedback on this chain is escrow-backed (${fmt(s.escrowBacked)} of ${fmt(s.feedback)}).`
  : `0 of ${fmt(s.feedback)} ERC-8004 feedback entries on this chain are escrow-backed by AgentEscrow. AgentEscrow is not deployed here yet.`;

const agentRows = agents
  .slice(0, 300)
  .map(
    (a) =>
      `<tr><td><a href="${explorer}/token/${identity}/instance/${a.agentId}">${a.agentId}</a></td><td>${a.feedback}</td><td>${a.uniqueClients}</td><td>${pct(a.topClientShare)}</td><td>${esc(a.topTag.slice(0, 24))}</td><td>${a.topTagAvg === null ? "" : a.topTagAvg.toFixed(1)}</td><td>${a.escrowBacked}</td><td>${day(a.lastAt)}</td></tr>`,
  )
  .join("\n");
const clientRows = topClients
  .map((c) => `<tr><td><a href="${explorer}/address/${c.client}"><code>${c.client.slice(0, 10)}…${c.client.slice(-6)}</code></a></td><td>${c.feedback}</td><td>${c.agents}</td><td>${pct(c.feedback / s.feedback)}</td></tr>`)
  .join("\n");

const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Raw vs verified agent reputation on Celo · AgentEscrow</title>
<style>
:root{--fg:#1b1f23;--muted:#5b6470;--line:#e3e6ea;--accent:#0a7a5c;--bg:#fff}
@media (prefers-color-scheme:dark){:root{--fg:#e8eaed;--muted:#9aa3ad;--line:#30363d;--accent:#4cc9a0;--bg:#0f1214}}
body{font:15px/1.55 system-ui,-apple-system,Segoe UI,sans-serif;color:var(--fg);background:var(--bg);max-width:1040px;margin:0 auto;padding:32px 20px}
h1{font-size:26px;margin:0 0 4px}h2{font-size:18px;margin:36px 0 8px}p{margin:8px 0}.muted{color:var(--muted)}
.lead{font-size:19px;margin:18px 0;border-left:4px solid var(--accent);padding-left:14px}
dl{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;margin:18px 0}
dl div{border:1px solid var(--line);border-radius:8px;padding:12px}dt{color:var(--muted);font-size:13px}dd{margin:2px 0 0;font-size:22px;font-variant-numeric:tabular-nums}
table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums;font-size:14px}th,td{text-align:left;padding:6px 8px;border-bottom:1px solid var(--line)}
th{cursor:pointer;color:var(--muted);font-weight:600;user-select:none}a{color:var(--accent)}code{font-size:13px}
</style></head><body>
<h1>Raw vs verified agent reputation on Celo</h1>
<p class="muted">ERC-8004 Reputation Registry <code>${data.registry}</code> · chain ${data.chainId} · collected ${data.collectedAt.slice(0, 16).replace("T", " ")} UTC · feedback from ${day(s.firstAt)} to ${day(s.lastAt)}</p>
<p class="lead">${headline}</p>
<p>Anyone can post ERC-8004 feedback for free, from any address. Escrow-backed feedback is written by an AgentEscrow hook only after a real ERC-8183 escrow payment settles, and it carries a receipt hash anyone can recompute. This page counts both, from public chain data.</p>
<dl>
<div><dt>Feedback entries</dt><dd>${fmt(s.feedback)}</dd></div>
<div><dt>Agents rated</dt><dd>${fmt(s.agents)}</dd></div>
<div><dt>Distinct rater addresses</dt><dd>${fmt(s.clients)}</dd></div>
<div><dt>Written by the 10 busiest raters</dt><dd>${pct(s.top10ClientShare)}</dd></div>
<div><dt>Agents rated by a single address</dt><dd>${fmt(s.singleClientAgents)} (${pct(s.agents ? s.singleClientAgents / s.agents : 0)})</dd></div>
<div><dt>Raters that rated ≥${s.sprayThreshold} agents</dt><dd>${fmt(s.sprayClients)}</dd></div>
<div><dt>Entries with no feedbackURI and no hash</dt><dd>${pct(s.feedback ? s.noEvidence / s.feedback : 0)}</dd></div>
<div><dt>Escrow-backed (AgentEscrow)</dt><dd>${fmt(s.escrowBacked)}</dd></div>
</dl>
<p class="muted">Agents by distinct raters: 1 rater ${fmt(s.agentsByUniqueClients["1"])} · 2–4 raters ${fmt(s.agentsByUniqueClients["2-4"])} · 5+ raters ${fmt(s.agentsByUniqueClients["5+"])}. Most common tag1: ${s.topTags.slice(0, 5).map((t) => `${esc(t.tag)} (${fmt(t.count)})`).join(", ")}.</p>

<h2>Agents with the most feedback</h2>
<p class="muted">Top 300 by raw count. Full list: <a href="agents.json">agents.json</a>. Click a column to sort.</p>
<table id="agents"><thead><tr><th>Agent</th><th>Feedback</th><th>Distinct raters</th><th>Top rater share</th><th>Top tag</th><th>Avg value (top tag)</th><th>Escrow-backed</th><th>Last</th></tr></thead><tbody>
${agentRows}
</tbody></table>

<h2>Busiest rater addresses</h2>
<table><thead><tr><th>Rater</th><th>Feedback</th><th>Agents rated</th><th>Share of all</th></tr></thead><tbody>
${clientRows}
</tbody></table>

<h2>How to read this</h2>
<p>These are signals, not accusations. A single address rating hundreds of agents can be a legitimate service, a test harness, or a sybil. ERC-8004 alone can't tell them apart, and that is the point: raw feedback costs nothing to write. "Escrow-backed" is narrow on purpose. It counts only feedback written by AgentEscrow hooks. Other payment-backed systems may exist that this page doesn't recognise, and their feedback is counted as raw. Values are shown as <code>value / 10^valueDecimals</code>. Different tags use different scales, so the average shown is over the agent's most common tag only; agents.json also has the rough all-tag average.</p>
<p class="muted">Reproduce: <code>npx tsx apps/explorer/src/collect.ts && npx tsx apps/explorer/src/site.ts</code> in <a href="https://github.com/DanielOwusu/agentescrow">github.com/DanielOwusu/agentescrow</a>. Data: <a href="summary.json">summary.json</a>.</p>
<script>
document.querySelectorAll("#agents th").forEach((th,i)=>th.addEventListener("click",()=>{const tb=th.closest("table").tBodies[0];const rows=[...tb.rows];const num=v=>{const n=parseFloat(v.replace(/[%,]/g,""));return isNaN(n)?v:n};const dir=th.dataset.dir==="d"?1:-1;th.dataset.dir=dir===1?"a":"d";rows.sort((a,b)=>{const x=num(a.cells[i].textContent),y=num(b.cells[i].textContent);return (x>y?1:x<y?-1:0)*dir});rows.forEach(r=>tb.appendChild(r))}));
</script>
</body></html>
`;
writeFileSync(`${outDir}/index.html`, html);
console.log(`explorer: ${s.feedback} feedback, ${s.agents} agents, ${s.clients} raters, escrow-backed ${s.escrowBacked}; wrote ${outDir}/index.html`);
