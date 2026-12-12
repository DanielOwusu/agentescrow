# Finding: how much agent reputation on Celo has a payment behind it?

**Snapshot:** Celo mainnet ERC-8004 Reputation Registry `0x8004BAa17C55a88189AE136b182e5fdA19dE9b63`. Every `NewFeedback` event from its deployment (block 58,396,729) to 2026-12-12 00:09 UTC, covering feedback written 2026-02-08 to 2026-12-09. To reproduce: `npx tsx apps/explorer/src/collect.ts && npx tsx apps/explorer/src/site.ts`. The page is [apps/explorer/dist/index.html](../apps/explorer/dist/index.html).

## Numbers

| | |
|---|---|
| Feedback entries | 30,186 |
| Agents with at least one feedback | 7,807 |
| Distinct rater addresses | 4,340 |
| Share written by the 10 busiest raters | 75.0% |
| Agents whose only rater is a single address | 5,784 (74.1%) |
| Agents with 5 or more distinct raters | 37 (0.5%) |
| Raters that rated 20 or more different agents | 9 |
| Entries with neither a `feedbackURI` nor a `feedbackHash` | 7,523 (24.9%) |
| **Escrow-backed (AgentEscrow hook as rater)** | **0** (AgentEscrow is not deployed on mainnet yet) |

Concentration among the raters:
- Two addresses each rated more than 3,500 agents (4,652 and 4,308 entries).
- One address wrote 3,453 entries for a single agent (#9308).
- Another wrote 1,790 entries for agent #187.

The most common `tag1` values are monitoring-style labels: `trust` (5,292), `epoch-fitness`, `sentinel8004`, `tycoon`, `agentguard`, `liveness`, `spawn`, `successRate` (1,408), `uptime` and `responseTime`.

## Checks

- Completeness spot check: for six (agent, rater) pairs, the three largest plus three random ones, the collected count equals the registry's own `getLastIndex(agentId, client)` read onchain. All six match exactly (docs/evidence.md E31).
- Data source: the Celo Blockscout logs API up to block about 62.3M, then JSON-RPC (Forno) in 5,000-block chunks. Entries are de-duplicated by (tx, logIndex). Timestamps after the switch are estimated from 1-second blocks, and the page shows dates only.

## What this does and does not say

- **It does not say that any of this feedback is fake.** Monitoring services, test harnesses and self-scoring tools are legitimate uses of the registry. Many of the tags suggest exactly that.
- **It does say that a consumer cannot tell those apart from paid outcomes using ERC-8004 alone.** Three quarters of the feedback comes from ten addresses. Three quarters of rated agents have exactly one rater. Writing an entry costs only gas.
- "Escrow-backed" here means only AgentEscrow's hooks. Other systems that write feedback after a payment may exist; this snapshot counts them as raw, because a rater address alone does not prove a payment.
- This is why AgentEscrow scores only `JobOutcome` events from settled escrow, and measures confidence by distinct paying humans, not entry count.
