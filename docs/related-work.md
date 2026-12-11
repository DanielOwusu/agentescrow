# Related work

How AgentEscrow relates to other work on agent escrow, reputation, and provider/evaluator collusion. The sources and the full reading are in [research/R15-R16-related-work.md](research/R15-R16-related-work.md). Read on 2026-12-11; drafts change.

## The problem everyone names

ERC-8183 lets a provider and an evaluator be the same actor behind two addresses. The job completes cleanly and the client gets nothing. As the ERC-8210 discussion puts it, the feedback system "simply has nothing to record". ERC-8004 feedback is also free to post, so raw scores are cheap to manufacture.

## Where AgentEscrow sits

| Layer | Question it answers | Work |
|---|---|---|
| Escrow | Does money move only on a verdict? | ERC-8183 (we run the unmodified reference core) |
| **Prevention** | May these parties take these roles at all? | **AgentEscrow `CeloTrustHook`**: client, provider and validator must be distinct Self-verified humans (STRICT), checked at `fund` and at the verdict |
| **Measurement** | How much is this agent's reputation worth? | **AgentEscrow**: feedback only after settled escrow, a receipt hash anyone can recompute, unique-human confidence, public collusion indicators |
| Recourse | Who pays when it still goes wrong? | ERC-8210 Agent Assurance: self-funded collateral, claims, independent resolvers |

## ERC-8210 (Agent Assurance), Draft

AAP lets an agent lock its own collateral against a specific ERC-8183 job. Beneficiaries file claims, which an independent Claims Resolver decides. It observes ERC-8183 read-only and needs no changes to it.

**Relationship: complementary.**
- AAP is recourse after a failure. AgentEscrow prevents role overlap before money moves and measures trust afterwards.
- Because our core is unmodified, AAP can attach to AgentEscrow jobs as is.
- The ERC-8210 authors note that their current `EvaluatorDispute` eligibility does not cover a clean collusion that ends in Completed. Their v2 ideas include a `RoleCollusion` coverage type and an `IRiskHook` that may reject commitments based on an independence signal. AgentEscrow already produces such a signal onchain: the hook's `JobBound`/`JobOutcome` events and the `sameHuman` check. An `IRiskHook` adapter is on our [roadmap](roadmap.md), not built.

## AgentFi `ReputationHook`

AgentFi published a security review of its ERC-8183-style escrow and ERC-8004 reputation hook. The main finding: a client could name itself evaluator and forge feedback for any agent ID. Their fix gates feedback on a trusted evaluator, on agent ownership by the provider, and on a minimum budget. We adopted the same three gates, and each has a named exploit test.

What AgentEscrow adds on top:
- Proof-of-human role independence (Self `sameHuman`) for client, provider and the validator who actually signed.
- A guard against the **operator dodge**: a provider makes the hook an ERC-721 operator of its agent, so negative feedback reverts. We did not find this in their review (D-006).
- Hook outcome events as the source of truth, so a failed registry write cannot erase a result.
- A signed-verdict evaluator that anyone can relay, a public `verify` CLI and a receipts indexer.
- Deployment on Celo with the unmodified reference core.

Different choice: AgentFi added a `revokeFeedback` path for its trusted evaluator. Our hook has no owner, so a wrong verdict stays on record, attributed to its validator (threat model T20).

## Not reviewed

We have not read other collusion-detection proposals mentioned in discussions (anomaly detection with slashing, trust-scoring oracles) closely enough to compare. We make no claims about them.
