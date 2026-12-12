/**
 * Raw vs verified reputation statistics. Pure functions over collected feedback, so every number on the explorer
 * can be reproduced from data/feedback-<chain>.json.
 *
 * "Escrow-backed" means the feedback's clientAddress is an AgentEscrow hook: the hook writes only after an
 * ERC-8183 escrow settles. Other payment-backed systems may exist; this explorer does not recognise them and
 * counts their feedback as raw.
 */
import type { RawFeedback } from "./model.js";

export interface AgentRow {
  agentId: string;
  feedback: number;
  uniqueClients: number;
  /** Mean of value / 10^decimals over all feedback (rough: tags use different scales). */
  avgValue: number | null;
  /** Mean of value / 10^decimals over the agent's most common tag1 only (same scale). */
  topTagAvg: number | null;
  topClientShare: number;
  escrowBacked: number;
  firstAt: number;
  lastAt: number;
  topTag: string;
}

export interface Summary {
  feedback: number;
  agents: number;
  clients: number;
  escrowBacked: number;
  escrowBackedShare: number;
  /** Share of all feedback written by the 10 most active clients. */
  top10ClientShare: number;
  /** Agents whose entire feedback comes from a single client address. */
  singleClientAgents: number;
  /** Clients that rated at least `sprayThreshold` different agents. */
  sprayClients: number;
  sprayThreshold: number;
  /** Feedback carrying neither a feedbackURI nor a feedbackHash (nothing to check it against). */
  noEvidence: number;
  agentsByUniqueClients: { "1": number; "2-4": number; "5+": number };
  topTags: { tag: string; count: number }[];
  firstAt: number | null;
  lastAt: number | null;
}

export function normalise(f: RawFeedback): number | null {
  const v = Number(f.value) / 10 ** f.decimals;
  return Number.isFinite(v) ? v : null;
}

export function computeStats(feedback: RawFeedback[], hooks: string[] = [], sprayThreshold = 20): { summary: Summary; agents: AgentRow[]; topClients: { client: string; feedback: number; agents: number }[] } {
  const hookSet = new Set(hooks.map((h) => h.toLowerCase()));
  const byAgent = new Map<string, RawFeedback[]>();
  const byClient = new Map<string, { n: number; agents: Set<string> }>();
  const tags = new Map<string, number>();
  let escrow = 0;
  let noEvidence = 0;
  for (const f of feedback) {
    (byAgent.get(f.agentId) ?? byAgent.set(f.agentId, []).get(f.agentId)!).push(f);
    const c = byClient.get(f.client) ?? byClient.set(f.client, { n: 0, agents: new Set() }).get(f.client)!;
    c.n++;
    c.agents.add(f.agentId);
    const t = f.tag1 || "(none)";
    tags.set(t, (tags.get(t) ?? 0) + 1);
    if (hookSet.has(f.client)) escrow++;
    if (!f.hasUri && !f.hasHash) noEvidence++;
  }

  const agents: AgentRow[] = [];
  const buckets = { "1": 0, "2-4": 0, "5+": 0 };
  let singleClient = 0;
  for (const [agentId, list] of byAgent) {
    const clients = new Map<string, number>();
    const tagCount = new Map<string, number>();
    let sum = 0;
    let n = 0;
    for (const f of list) {
      clients.set(f.client, (clients.get(f.client) ?? 0) + 1);
      tagCount.set(f.tag1 || "(none)", (tagCount.get(f.tag1 || "(none)") ?? 0) + 1);
      const v = normalise(f);
      if (v !== null) {
        sum += v;
        n++;
      }
    }
    const topTag = [...tagCount.entries()].sort((a, b) => b[1] - a[1])[0]![0];
    const topVals = list.filter((f) => (f.tag1 || "(none)") === topTag).map(normalise).filter((v): v is number => v !== null);
    const uc = clients.size;
    if (uc === 1) singleClient++;
    buckets[uc === 1 ? "1" : uc <= 4 ? "2-4" : "5+"]++;
    agents.push({
      agentId,
      feedback: list.length,
      uniqueClients: uc,
      avgValue: n ? sum / n : null,
      topTagAvg: topVals.length ? topVals.reduce((a, b) => a + b, 0) / topVals.length : null,
      topClientShare: Math.max(...clients.values()) / list.length,
      escrowBacked: list.filter((f) => hookSet.has(f.client)).length,
      firstAt: Math.min(...list.map((f) => f.time)),
      lastAt: Math.max(...list.map((f) => f.time)),
      topTag,
    });
  }
  agents.sort((a, b) => b.feedback - a.feedback || Number(a.agentId) - Number(b.agentId));

  const topClients = [...byClient.entries()]
    .map(([client, c]) => ({ client, feedback: c.n, agents: c.agents.size }))
    .sort((a, b) => b.feedback - a.feedback);
  const top10 = topClients.slice(0, 10).reduce((s, c) => s + c.feedback, 0);
  const times = feedback.map((f) => f.time);

  return {
    summary: {
      feedback: feedback.length,
      agents: byAgent.size,
      clients: byClient.size,
      escrowBacked: escrow,
      escrowBackedShare: feedback.length ? escrow / feedback.length : 0,
      top10ClientShare: feedback.length ? top10 / feedback.length : 0,
      singleClientAgents: singleClient,
      sprayClients: topClients.filter((c) => c.agents >= sprayThreshold).length,
      sprayThreshold,
      noEvidence,
      agentsByUniqueClients: buckets,
      topTags: [...tags.entries()].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count).slice(0, 10),
      firstAt: times.length ? Math.min(...times) : null,
      lastAt: times.length ? Math.max(...times) : null,
    },
    agents,
    topClients: topClients.slice(0, 25),
  };
}
