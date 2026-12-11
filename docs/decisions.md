# Decision log

Format: context, options, choice, reason.

## D-001: Use ERC-8183 reference core, unmodified (2026-12-11)
- Context: ERC-8183 already standardizes agent job escrow.
- Options: (a) custom escrow; (b) fork and modify the reference; (c) deploy the reference unmodified and add a hook.
- Choice: (c).
- Reason: standards alignment, smaller new audit surface, and ERC-8210 compatibility. A reviewer could see a reference deployment as a wrapper, so all new code (hook, evaluator, SDK, bridge, verifier) is listed separately in the README.

## D-002: Pin `erc-8183/base-contracts` at `142e669c1fd318486a4628395b629f033654dd06` (2026-12-11)
- Latest `main` on the day. 76/76 upstream tests pass. Vendored as a git submodule so zero diff is checkable with `git -C contracts/vendor/erc-8183-base-contracts status`.
- Our Foundry project reuses the submodule's OpenZeppelin 5.6.1 and forge-std, so the core compiles with exactly the dependencies upstream tests ran with.

## D-003: Read providerAgentId from the core, no `registerJob` (2026-12-11)
- Context: the original design had a `hook.registerJob(jobId, agentId)` call in case the core could not pass the agent ID.
- Finding: the core stores `providerAgentId` in the Job struct. It is set at `createJob`/`setProvider`, and can't change once a provider is set.
- Choice: the hook reads `core.getJob(jobId).providerAgentId` at `fund` and snapshots it in `jobAgent[jobId]`. The extra transaction and API surface are not needed.

## D-004: Independence checks at `setBudget` and `fund` (2026-12-11)
- Context: `createJob` and `setProvider` are not hooked.
- Choice: run the full checks in `beforeAction(fund)`, the last gate before money moves. Also run the cheap address checks in `beforeAction(setBudget)` so bad jobs fail early.

## D-005: Block milestone claims in v1 (2026-12-11)
- Context: `submitClaim`/`settleClaim`/`approveClaim`/`rejectClaim` partially settle jobs, which makes the reputation outcome ambiguous.
- Choice: the hook reverts in `beforeAction` for the claim selectors. Jobs using this hook are submit/complete/reject only. Roadmap: claim-aware reputation.

## D-006: Hook emits its own outcome events; reputation is computed from them (2026-12-11)
- Context: a provider can make the hook an ERC-721 operator of its agent NFT. Then `giveFeedback` from the hook reverts ("Self-feedback not allowed") and negative feedback is dodged.
- Choice: (1) `fund` reverts if `identity.isAuthorizedOrOwner(hook, agentId)`. (2) `afterAction` always emits `JobOutcome` before trying the registry, and emits `FeedbackFailed` on error. (3) The SDK, explorer and verify CLI count `JobOutcome` events as the source of truth, with registry feedback as the public mirror.

## D-007: Independence of the evaluator is checked on the validator signer (2026-12-11)
- Context: in STRICT mode the evaluator is the `SignedVerdictEvaluator` contract, which has no passport.
- Choice: the evaluator forwards `abi.encode(validator)` as `optParams` on `complete`/`reject`. The hook trusts that value only from allowlisted evaluators, and checks `!sameHuman(validator, client)` and `!sameHuman(validator, provider)` at verdict time.

## D-008: Expiry fault attribution (2026-12-11)
- Context: a job can expire from Funded (the provider never delivered) or from Submitted (the evaluator never ruled, even after the 1h grace period).
- Choice: `recordExpiry` writes value 0 for the provider only if the job expired while Funded. An expiry from Submitted is recorded as `FeedbackSkipped("evaluator-timeout")`. Punishing the provider for an evaluator failure would be wrong.

## D-009: Reject feedback only from Submitted (2026-12-11)
- Context: an evaluator can reject while Funded, before the provider has had a chance to submit.
- Choice: negative feedback is written only if the job was Submitted when rejected (and STRICT mode). A reject from Funded is skipped with "rejected-before-submit". Open-state rejects (client/provider cancel) are never scored.
