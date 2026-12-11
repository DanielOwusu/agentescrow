# R15 / R16: ERC-8210 and other provider/evaluator collusion work

**Questions:**
- R15: How does ERC-8210 (Agent Assurance) work, and can our hook and evaluator coexist with it?
- R16: What do other ERC-8183 reputation hooks and anti-collusion efforts do, and how is AgentEscrow different?

**Sources read on 2026-12-11:**
- ERC-8210 draft text: https://eip.tools/eip/8210 (Draft, created 2026-03-11, requires ERC-8183, ERCs PR #1632 open). eips.ethereum.org returned 404 for 8210 on that date.
- Discussion: https://ethereum-magicians.org/t/draft-erc-agent-assurance-protocol/28097 (print view, full thread).
- AgentFi security-review fixes: https://github.com/felippeyann/agentfi/pull/140 (merged 2026-10-06). The repo license is reported as NOASSERTION, so we read it and **copied nothing**.
- Not read: the TermiX AACP whitepaper. It is listed only as "related design" and nothing is claimed about it.

## R15: ERC-8210 (Agent Assurance Protocol, AAP)

What it is:
- **Self-funded collateral, not pooled insurance.** An Assured Agent deposits into an `AssuranceAccount`, then calls `commitToJob()` to reserve a `JobAssurance` against one ERC-8183 job. A `Beneficiary`, fixed at commit time, can file one `Claim`. A `Claims Resolver`, distinct from the ERC-8183 evaluator, adjudicates it. Payouts come from the agent's own account.
- **Core coverage types:**
  - `JobFailure`: the job was rejected or expired because of non-delivery
  - `SettlementDefault`: the job completed, but payout was blocked and the Assured Agent is at fault
  - `EvaluatorDispute`: the Assured Agent is the evaluator, and the job must be in a formal dispute state or carry an onchain dispute attestation
- `AMLFreeze` is an optional coverage type.
- **Integration with ERC-8183 is read-only observation.** The draft says: "AAP integrates with ERC-8183 through read-only observation; it does not require modifications to ERC-8183 contracts." Eligibility must come from verifiable ERC-8183 job state or onchain attestations.
- **Recusal rule:** in an `EvaluatorDispute`, the job's evaluator must not also resolve the claim. This is AAP's own role-independence rule, applied at the claims layer.
- **Optional `IRiskHook.computeRecommendedAmount(agent, coverageType, jobValue)`** MAY read ERC-8004-compatible reputation to size collateral. The Security Considerations warn that external reputation inputs need freshness rules and resistance to manipulation.
- The draft's examples assume USDC on Base. The spec itself is chain-agnostic.

What the discussion adds:
- A participant put the exact attack we target: when a job reaches Completed with a clean attestation from a colluding evaluator, "the feedback system simply has nothing to record. The harm is invisible at the protocol layer."
- The ERC-8210 authors replied that, as written, `EvaluatorDispute` eligibility requires a dispute state or attestation. In a pure collusion case where the job sits in Completed, "fileClaim [would] revert". The current version cannot cover it.
- Proposed v2 directions:
  - a `RoleCollusion` coverage type
  - promoting the evidence object to the interface
  - an `IRiskHook` that MAY reject `commitToJob` based on an "independence signal between Beneficiary and Assured Agent"
- Others in the thread describe trust-scoring services that discount ERC-8004 reviews, which are "essentially free to manufacture".

**Can we coexist?** Yes, with no changes on either side:
- AAP watches ERC-8183 state read-only, and our core is the unmodified reference. Any AAP deployment on Celo could attach `JobAssurance`s to AgentEscrow jobs.
- The layers do different jobs at different times:

  | | When | What |
  |---|---|---|
  | AgentEscrow | before money moves (at `fund`) and at the verdict | blocks role overlap: one human cannot be two of client, provider and validator |
  | AgentEscrow | after settlement | measures: escrow-backed reputation, plus collusion indicators |
  | AAP | after a failure | economic recourse from the responsible agent's collateral |

- Our outputs are the kind of input the AAP v2 discussion asks for. The hook's `JobBound`/`JobOutcome` events and the `sameHuman` result are an onchain, reproducible **independence signal**. Our escrow-backed score is a reputation input that cannot be manufactured for free, which addresses the manipulability concern in AAP's Security Considerations. All of this is a proposal: we have not built an `IRiskHook` adapter.

**Limits of the comparison:** ERC-8210 is a Draft with an open PR and a v2 under discussion. Re-read it before quoting specifics in the application.

## R16: AgentFi `ReputationHook` review (PR #140)

AgentFi has its own ERC-8183-style `AgentJobEscrow` and a `ReputationHook` that writes ERC-8004 feedback. Its review found ten issues; these are the ones relevant to us, with how AgentEscrow handles each:

| AgentFi finding | Their fix | AgentEscrow |
|---|---|---|
| F1: a client names itself evaluator and attaches a victim's agentId with a dust budget, forging feedback | trusted-evaluator gate, `ownerOf`/`getAgentWallet == provider`, `minFeedbackBudget`, `FeedbackSkipped(reason)` | Same three gates, adopted from their published review and each covered by a named exploit test. In addition: OPEN mode never writes negative feedback (D-009); the agent is bound at `fund` from the core's own `providerAgentId` (D-003); and the hook refuses to be an NFT operator of the agent, the **operator dodge** (D-006). We did not find that last one in their review. |
| Identity probes: `try/catch` does not catch return-data decoding failures, which could revert settlement | strict `staticcall` decoding | Checked against our code: the identity probes run in `beforeAction(fund)`, where a revert only blocks funding (a gate, not stuck money). `afterAction` makes only two calls: `core.getJob` (the trusted core that called us) and `giveFeedback`, which returns nothing to decode. Settlement cannot be bricked this way. |
| F7: expiry race on Submitted jobs (evaluator `complete` vs `claimRefund` after expiry) | documented, plus tests | Ours is the unmodified core, so the same race exists. `recordExpiry` attributes an expiry from Submitted to the evaluator, not the provider (D-008). Follow-up: add a named test for the race. |
| F8: a revoke path for wrongly written feedback (`revokeFeedback`, trusted evaluator only) | added | **Deliberately absent.** The hook has no owner, so nobody can rewrite history. The trade-off is that a wrong verdict stays, and it is visible as a `JobOutcome` with its validator. Listed in limitations. |
| F10: a hook flipped after `fund` | tests | In our setup only the core admin (the Safe) can change hook whitelisting. Documented as an admin power in the README and threat model. |

Their scope differs from ours:
- they run their own escrow contract; we run the unmodified reference core
- they deploy on Base/QDay; we deploy on Celo
- they have no proof-of-human role independence
- they have no signed-verdict evaluator with validator-level human checks
- they have no public receipt verifier

## Decision

- Write `docs/related-work.md` (public) with the positioning above. Wording: "complementary to ERC-8210"; never "first".
- Roadmap entries:
  - an `IRiskHook` adapter that exposes AgentEscrow's independence signal and verified score to AAP deployments
  - an assurance-aware hook mode that requires an AAP `JobAssurance` above a budget threshold
- Follow-up test: the expiry race on a Submitted job (AgentFi F7 equivalent) against the unmodified core.

## Open items

- Re-read ERC-8210 before submitting; it may change (v2 and `RoleCollusion`).
- Consider posting our hook design and the operator-dodge finding to the ERC-8183 and ERC-8210 threads (upstream engagement, roadmap X3). Daniel posts.
