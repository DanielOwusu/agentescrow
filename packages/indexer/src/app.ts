import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { scoreReputation, type AgentEscrow, type HookMode, type OutcomeRecord } from "@agentescrow/sdk";
import type { Store } from "./store.js";

const json = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { "content-type": "application/json", "access-control-allow-origin": "*" });
  res.end(JSON.stringify(body, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2));
};

export interface IndexerDeps {
  ae: AgentEscrow;
  store: Store;
  explorerUrl: string;
}

/** Pulls new outcomes from chain into the store. Returns the number of outcome rows seen. */
export async function syncOnce({ ae, store }: Pick<IndexerDeps, "ae" | "store">): Promise<number> {
  const last = store.getMeta("lastBlock");
  const head = await ae.publicClient.getBlockNumber();
  const fromBlock = last ? BigInt(last) + 1n : ae.deployment.deployedAtBlock;
  if (fromBlock > head) return 0;
  const rows = await ae.getOutcomes({ fromBlock });
  store.upsertOutcomes(rows);
  store.setMeta("lastBlock", head.toString());
  return rows.length;
}

export function handler({ ae, store, explorerUrl }: IndexerDeps) {
  const d = ae.deployment;
  return async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const url = new URL(req.url ?? "/", "http://x");
      const p = url.pathname;
      if (p === "/health") {
        return json(res, 200, { ok: true, chainId: d.chainId, core: d.core, lastBlock: store.getMeta("lastBlock"), outcomes: store.outcomes().length });
      }
      let m = p.match(/^\/receipts\/(0x[0-9a-fA-F]{40})\/(\d+)\.json$/);
      if (m) {
        const [, core, jobId] = m as unknown as [string, string, string];
        if (core.toLowerCase() !== d.core.toLowerCase()) return json(res, 404, { error: "unknown core" });
        const cached = store.getReceipt(core, jobId);
        if (cached) return json(res, 200, JSON.parse(cached));
        const receipt = await ae.buildReceipt(BigInt(jobId));
        store.putReceipt(core, jobId, JSON.stringify(receipt));
        return json(res, 200, receipt);
      }
      m = p.match(/^\/agents\/(\d+)\/reputation$/);
      if (m) {
        const agentId = BigInt(m[1]!);
        const mode = (url.searchParams.get("mode") ?? "strict") as HookMode | "both";
        const all = store.outcomes();
        const hooks = mode === "both" ? ae.hooks : [ae.hookFor(mode)];
        const set = new Set(hooks.map((h) => h.toLowerCase()));
        return json(res, 200, scoreReputation(agentId, all.filter((o) => set.has(o.hook.toLowerCase())), all));
      }
      if (p === "/jobs") return json(res, 200, store.outcomes());
      if (p === "/" || p === "/evidence") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        return res.end(evidencePage(store.outcomes(), d.core, explorerUrl));
      }
      return json(res, 404, { error: "not found" });
    } catch (e) {
      return json(res, 500, { error: (e as Error).message });
    }
  };
}

export function startServer(deps: IndexerDeps, port: number) {
  const server = createServer(handler(deps));
  server.listen(port);
  return server;
}

const STATUS = ["Open", "Funded", "Submitted", "Completed", "Rejected", "Expired"];
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export function evidencePage(rows: OutcomeRecord[], core: string, explorer: string): string {
  const tr = rows
    .map(
      (o) => `<tr><td>${o.jobId}</td><td>${o.agentId}</td><td>${STATUS[o.terminalStatus] ?? o.terminalStatus}</td><td>${o.scored ? "yes" : "no"}</td>
<td>${(Number(o.budget) / 1e6).toFixed(2)}</td><td><a href="${esc(explorer)}/tx/${o.outcomeTx}">${o.outcomeTx.slice(0, 10)}…</a></td>
<td><a href="/receipts/${core}/${o.jobId}.json">receipt</a></td></tr>`,
    )
    .join("\n");
  return `<!doctype html><meta charset="utf-8"><title>AgentEscrow evidence</title>
<style>body{font:14px system-ui;margin:2rem;max-width:1000px}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #ddd;padding:6px;text-align:left}</style>
<h1>AgentEscrow: settled jobs</h1><p>Every row is reproducible from chain data: <code>npx -y @agentescrow/cli verify &lt;jobId&gt;</code>. Core <code>${esc(core)}</code>.</p>
<table><tr><th>job</th><th>agent</th><th>outcome</th><th>scored</th><th>budget (USD)</th><th>tx</th><th>receipt</th></tr>${tr}</table>`;
}
