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

## D-010: Deliverable URL convention for reference agents (2026-12-11)
- Context: ERC-8183 stores only a `bytes32` deliverable hash. The validator needs the content, and the core has no URI field.
- Options: (a) put a URI in `submit` `optParams` (the core passes it only to the hook, not to events), (b) an extra registry contract, (c) a URL convention derived from the provider's ERC-8004 registration file.
- Choice: (c). The provider serves job N at `<origin of its agentescrow service endpoint>/deliverables/<core>/<N>.json`. The onchain hash binds the content, so the URL needs no trust; a provider that does not serve it gets rejected (`deliverable-unavailable`) after 5 attempts.
- Reason: no new contract, no core change, and any validator can find the content from chain data plus the registration file.

## D-011: Reference agents read Celo mainnet oracle data, whatever chain the job settles on (2026-12-11)
- Context: the provider sells Mento FX rate snapshots. Testnet jobs still need real data so the validator's check means something.
- Choice: provider and validator always read Mento SortedOracles on Celo mainnet (read-only, `DATA_RPC_URL`). The snapshot names its source chain, oracle and block, and is bound to `(chainId, core, jobId)` of the job so it cannot be replayed into another job.
- Validator rule: an exact match when the oracle report is unchanged; within 100 bps when the oracle has updated since; report age at most 3 days (the observed median age was about 22 hours, E21). The tolerance values are reference defaults, not a claim about FX accuracy.

## D-012: Attribution tag on every agent transaction (2026-12-11)
- Context: Celo's ERC-8021 attribution tags credit onchain activity to an app. Any `[a-z0-9_]{1,32}` code is valid.
- Choice: the reference agents append `toDataSuffix("agentescrow")` (`@celo/attribution-tags` 0.7.0) to all calldata through the SDK's `dataSuffix` option. Solidity ignores trailing calldata, which the local demo shows end to end. We add no platform codes, since those belong to the platform (per the Celo docs). If Celo issues the project a code, it is added alongside ours.

## D-013: Reference-agent prices sit above `minFeedbackBudget` (2026-12-11)
- Context: the first demo priced jobs at 0.05 USDC, below the deployed `minFeedbackBudget` of 0.10. The jobs settled but correctly earned no reputation.
- Choice: provider default price 0.15 USDC and buyer default cap 0.20 USDC. The provider warns at startup if its price is below the hook's `minFeedbackBudget`.

## D-014: Tolerate RPC lag in the SDK; `fund` takes the agreed price (2026-12-12)
- Context: on live Sepolia, Forno answered from a node that was a block behind (E34). Two failures: a simulation reverted on a job that existed, and a buyer funded with a zero budget it had just read.
- Options: (a) require a sticky single-node RPC; (b) retry blindly; (c) wait for the RPC to reach the mined block, retry only *simulated reverts* a bounded number of times, and make `fund` use the price the buyer agreed to.
- Choice: (c). After each mined tx the SDK waits until `getBlockNumber` reaches that block. A simulated revert is retried 3 times, 1.5 s apart (`simulateRetries`, `retryDelayMs`); a real revert repeats and is thrown. `fund(jobId, { token, budget })` passes the agreed values to the core's `expectedToken`/`expectedBudget`, so a provider that changes the price between the buyer's check and the fund makes the fund revert. Without `expected`, `fund` waits briefly for a non-zero budget.
- Reason: this keeps public RPCs usable for any integrator, and it fixes a real gap: before this, the SDK re-read the budget at fund time, which bypassed the core's price protection.

## D-015: Receipts are published on GitHub Pages (2026-12-14)
- Context: `CeloTrustHook.receiptsBaseURI` is set once in the constructor with no setter, and every feedback entry links to `<base>/receipts/<core>/<jobId>.json`. On mainnet it must point at a real, lasting host.
- Options: (a) GitHub Pages under the repo; (b) a custom domain (flexible hosting, costs money and setup time); (c) a self-hosted indexer (needs a server to stay up).
- Choice: (a), chosen by Daniel. Base `https://danielowusu.github.io/agentescrow`. A scheduled workflow (`.github/workflows/pages.yml`, every 30 min) runs `packages/indexer/src/export.ts`, which writes one static JSON per terminal job and reuses already-published receipts only when their hash matches the onchain outcome.
- Trade-off, stated plainly: the links break if the repo or the GitHub account is renamed. Receipts stay recomputable from chain data (`agentescrow verify`), so a broken link loses convenience, not verifiability.

## D-016: npm packages ship the verified deployment addresses; bridge moves to zod 4 (2026-12-15)
- Context: before publishing, `agentescrow verify` and the MCP bridge both required a path to `contracts/deployments/<chainId>.json`, which npm users do not have. `npm audit` on a clean install of the packed bridge reported GHSA-mrhx-c7xc-m3w5 (zod < 4.6.6 can exhaust memory validating oversized constrained collections), high severity, no zod 3 fix.
- Options: (a) ship the JSON files inside the packages; (b) embed the addresses in the SDK with a test that compares them to the JSON files; (c) fetch them from GitHub at runtime (network trust, breaks offline).
- Choice: (b). `AGENTESCROW_DEPLOYMENTS` and `knownDeployment(chainId)` in `@agentescrow/sdk`; Celo mainnet is the default, `--chain`/`AGENTESCROW_CHAIN` picks Sepolia, `--deployment`/`AGENTESCROW_DEPLOYMENT` still overrides. `packages/sdk/test/deployments.test.ts` fails if the built-in addresses drift from `contracts/deployments/*.json`. Bridge and root pin zod 4.6.7 (the MCP SDK accepts `^3.25 || ^4.0`); the bridge's 7 tests pass unchanged.
- Package names (chosen by Daniel): `@agentescrow/sdk`, `@agentescrow/cli` (bin `agentescrow`; run as `npx @agentescrow/cli verify <jobId>`) and `@agentescrow/bridge` (bins `agentescrow-mcp` for stdio, `agentescrow-bridge` for HTTP + A2A). All three publish with `access: public` under the npm org `agentescrow`. The unscoped name `agentescrow` was refused by npm on 2026-12-15 ("too similar to existing package agent-escrow").
- Checked from packed tarballs installed in an empty folder: `agentescrow verify 2` → PASS on mainnet; `agentescrow-mcp` lists 12 tools and `get_job 2` returns the mainnet job; `agentescrow-bridge` serves the A2A card; `npm audit` → 0 vulnerabilities.
