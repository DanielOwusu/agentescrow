# Threat model (draft, 2026-12-11)

Status: **unaudited**. Built with Claude Code and reviewed by a human. See `docs/decisions.md` and `contracts/test/`.

## System and trust boundaries

| Component | Who controls it | Trust assumption |
|---|---|---|
| ERC-8183 core (unmodified reference, UUPS proxy) | Admin = Safe multisig (Daniel + 1 signer) | The admin can upgrade, pause, change fees, whitelist hooks, detach hooks from in-flight jobs, and **`emergencyWithdraw` escrowed funds while paused**. This is the largest trust assumption. Roadmap: timelock, then renounce upgrades after independent review. |
| `CeloTrustHook` | Nobody | No owner and no upgrades. Config, including the trusted evaluator list, is fixed at deployment. A new list means a new hook address. |
| `SignedVerdictEvaluator` | `validatorAdmin` = Safe | The Safe adds and removes validators. A compromised Safe could add a validator that signs bad verdicts, but only within STRICT independence checks. |
| ERC-8004 registries (Celo) | ERC-8004 maintainers (upgradeable) | Registry behavior can change through an upgrade. The hook tolerates registry failure (settlement never depends on it). |
| Self Agent ID registry | Self Protocol (3/5 and 2/5 multisigs, upgradeable) | We trust Self's proof-of-human and its `sameHuman` nullifier logic. |
| Receipts indexer / host | Us | Not trusted: every receipt is recomputable from chain data (`agentescrow verify`). |

## Assets
1. Escrowed stablecoins (held only by the core).
2. Integrity of escrow-backed reputation (feedback written by the hook).

## Threats and mitigations

| # | Threat | Mitigation | Test |
|---|---|---|---|
| T1 | **Provider = evaluator** (same actor, two addresses) completes its own job | The core blocks the same address. STRICT: the evaluator must be allowlisted, and the deciding validator must be a different Self human from the provider | `test_sameHuman_evaluatorProvider_revertsAtVerdict`, `test_validatorSameHumanAsProvider_revertsViaHook` |
| T2 | **Client = evaluator** rejects honest work (negative feedback griefing) | The hook enforces client≠evaluator (the core does not). STRICT: validator≠client and a different human. OPEN: negative feedback is never written | `test_clientAsEvaluator_reverts`, `test_validatorIsClient_reverts`, `test_open_reject_neverWritesNegative` |
| T3 | Client names a friend as evaluator, attaches a victim's agentId, and forges feedback (AgentFi-style) | STRICT: trusted evaluator only. Both modes: agentId must be owned by, or have agentWallet ==, the provider | `test_exploit_untrustedEvaluator_blockedInStrict`, `test_exploit_foreignAgentId_*` |
| T4 | Provider attaches a burner agentId to dodge negative feedback | Binding check at fund. The agentId is immutable after the provider is set (core) and snapshotted by the hook | `test_exploit_foreignAgentId_blockedInStrict` |
| T5 | **Operator dodge:** provider makes the hook an operator of its agent NFT, so `giveFeedback` reverts with "Self-feedback not allowed" | Fund reverts if the hook is an operator. If approval comes later, `JobOutcome` still records the scored result, and the SDK counts it | `test_exploit_operatorDodge_*`, fork test |
| T6 | One human runs client + provider (self-dealing for reputation) | STRICT: `sameHuman(client, provider)` must be false, with fresh proofs. **Shown on Celo mainnet (S2, E45):** two agents from one passport, `fund` reverted with `SameHuman`. Open question: one human with two *different* documents may get two nullifiers and not be linked (to verify against Self's docs) | `test_sameHuman_clientProvider_reverts`, `test_staleProof_reverts`, mainnet S2 |
| T7 | **Two colluding humans wash-trade** | Not preventable onchain. Bounded: confidence = min(1, uniqueHumans/5), so 2 colluders cap at 0.4. Visible: explorer shows reciprocal pairs, evaluator concentration and shared funding. Costly: every job pays a real budget ≥ `minFeedbackBudget` plus gas | SDK scoring tests (Phase 2) |
| T8 | Validator collusion (a validator approves a friend's junk) | Validators are Self humans checked against client and provider. The validator set is curated by the Safe. Evaluator concentration is published. Roadmap: quorum, randomized assignment, ERC-8210 collateral | (roadmap) |
| T9 | Registry outage or revert blocks settlement | All registry writes are try/catch with a 400k gas cap. Settlement always completes | `test_revertingRegistry_settlementSucceeds`, `test_gasGriefingRegistry_settlementSucceeds` |
| T10 | Caller supplies just enough gas that the capped registry call fails and feedback is silently skipped | The hook requires gasleft ≥ cap·64/63 + reserve before the call, else the whole tx reverts (nothing settles; retry with more gas) | `test_insufficientGas_guardFires` (sweep: every successful settlement wrote feedback) |
| T11 | Milestone claims make outcomes ambiguous | Claims are disabled on hooked jobs (D-005) | `test_claimsDisabled` |
| T12 | Expiry blamed on the wrong party | Funded→Expired = provider fault (0). Submitted→Expired = evaluator timeout (skip) | `test_recordExpiry_*` |
| T13 | Verdict replay / cross-job / flipped verdict / expired verdict | EIP-712 domain separation, per-job nonce, deadline, jobId and approve are inside the signed struct | `SignedVerdictEvaluator.t.sol` |
| T14 | Spam of tiny jobs to farm count | `minFeedbackBudget` (default 0.10 USDC), and scoring uses unique counterparties and humans, not raw count | `testFuzz_budget_feedbackThreshold` |
| T15 | Admin compromise drains escrow | Safe with ≥2 signers, small launch amounts, documented in the README. Not mitigated technically in v1 | n/a |
| T16 | Stuck funds | Core `claimRefund` is permissionless and not hookable. The hook can't block refunds | invariant `coreBalanceMatchesOpenEscrow` |
| T17 | Hook detached by the admin (`batchDetachHook`) mid-job | The job continues as vanilla ERC-8183 with no feedback. Visible onchain (`HookDetached`) | n/a |
| T18 | Stablecoin blacklist or pause (USDC/USDT issuers) freezes escrow | Inherent to the tokens. Documented. Small amounts only | n/a |
| T19 | Expiry race on a Submitted job: the evaluator settles late, or the client refunds first after the 1h grace | Inherent to the unmodified core (first call wins). The hook records exactly one outcome either way, and an expiry from Submitted is never charged to the provider (D-008) | `test_expiryRace_*` (3 tests) |
| T20 | A wrong verdict cannot be revoked | By design: the hook has no owner, so no one can rewrite feedback. The verdict stays attributable (`JobOutcome` plus the validator in `VerdictRelayed`), and consumers can discount a validator. A revoke path would need an admin power, so it is roadmap only | n/a |

## Known limitations (state these in README and application)
- Unaudited. Slither: 0 high/medium, 2 low (triaged in `docs/security/slither.md`).
- Self proves unique humans, not independent humans (T7).
- The core admin is powerful (T15, `emergencyWithdraw`).
- STRICT mode needs three distinct passport holders per job (client, provider, validator).
- No revoke path for a wrong verdict (T20).
- Reputation reads (`getSummary`) loop over all hook feedback for an agent: fine for off-chain reads, unsuitable for onchain consumers at scale.
