import type { Address } from "viem";
import { JobStatus, type CollusionIndicators, type OutcomeRecord, type VerifiedReputation } from "./types.js";

export const CONFIDENCE_TARGET = 5;
export const REPUTATION_FORMULA =
  "Scored jobs = JobOutcome events with scored=true from AgentEscrow hooks (escrow-backed, budget >= minFeedbackBudget, " +
  "agent bound to provider). successRate = successes / jobs. confidence = min(1, uniqueHumans / 5) when client humans " +
  "are resolvable via Self Agent ID, else min(1, uniqueCounterparties / 5).";

const lower = (a: Address) => a.toLowerCase() as Address;

/**
 * Pure scoring over outcome records for one agent. `allOutcomes` (optional) is the full outcome set across agents,
 * used to find reciprocal pairs (this provider paying its own clients).
 */
export function scoreReputation(
  agentId: bigint,
  outcomes: OutcomeRecord[],
  allOutcomes: OutcomeRecord[] = outcomes,
): VerifiedReputation {
  const scored = outcomes.filter((o) => o.agentId === agentId && o.scored);
  const successes = scored.filter((o) => o.terminalStatus === JobStatus.Completed).length;
  const failures = scored.length - successes;

  const volume: Record<string, bigint> = {};
  const counterparties = new Map<Address, number>();
  const deciders = new Map<Address, number>();
  const humans = new Set<string>();
  let humansKnown = scored.length > 0;
  let lastJobAt: bigint | null = null;

  for (const o of scored) {
    const t = lower(o.token);
    volume[t] = (volume[t] ?? 0n) + o.budget;
    const c = lower(o.client);
    counterparties.set(c, (counterparties.get(c) ?? 0) + 1);
    const d = lower(o.validator ?? o.evaluator);
    deciders.set(d, (deciders.get(d) ?? 0) + 1);
    if (o.clientHuman !== undefined && o.clientHuman !== 0n) humans.add(o.clientHuman.toString());
    else humansKnown = false;
    if (lastJobAt === null || o.settledAt > lastJobAt) lastJobAt = o.settledAt;
  }

  const uniqueCounterparties = counterparties.size;
  const uniqueHumans = humansKnown ? humans.size : null;
  const basis = uniqueHumans !== null ? "uniqueHumans" : "uniqueCounterparties";
  const confidence = Math.min(1, (uniqueHumans ?? uniqueCounterparties) / CONFIDENCE_TARGET);

  return {
    agentId,
    jobs: scored.length,
    successes,
    failures,
    successRate: scored.length ? successes / scored.length : null,
    volume,
    uniqueCounterparties,
    uniqueHumans,
    uniqueEvaluators: deciders.size,
    lastJobAt,
    confidence,
    confidenceBasis: basis,
    feedbackFailures: scored.filter((o) => o.feedbackFailed).length,
    indicators: indicators(scored, counterparties, deciders, allOutcomes),
    formula: REPUTATION_FORMULA,
  };
}

function maxShare(m: Map<Address, number>, total: number): number {
  if (total === 0) return 0;
  return Math.max(0, ...m.values()) / total;
}

function indicators(
  scored: OutcomeRecord[],
  counterparties: Map<Address, number>,
  deciders: Map<Address, number>,
  all: OutcomeRecord[],
): CollusionIndicators {
  const providerWallets = new Set(scored.map((o) => lower(o.provider)));
  const reciprocal = new Set<Address>();
  for (const o of all) {
    // provider of this agent acted as client and paid one of its own counterparties
    if (providerWallets.has(lower(o.client)) && counterparties.has(lower(o.provider))) reciprocal.add(lower(o.provider));
  }
  const times = scored.map((o) => o.settledAt).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  let maxPerHour = 0;
  for (let i = 0, j = 0; i < times.length; i++) {
    while (times[i]! - times[j]! > 3600n) j++;
    maxPerHour = Math.max(maxPerHour, i - j + 1);
  }
  return {
    evaluatorConcentration: maxShare(deciders, scored.length),
    topCounterpartyShare: maxShare(counterparties, scored.length),
    reciprocalCounterparties: [...reciprocal],
    maxJobsPerHour: maxPerHour,
  };
}
