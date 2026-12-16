# Progress

## 2026-12-11 (Day 1)

### Done
- Toolchain: Foundry 1.10.1, Slither (uv), pnpm workspace (TS 5.9, viem 2.58, vitest 3.2).
- ERC-8183 reference vendored at `142e669c` (submodule, zero diff). Upstream tests 76/76.
- Research: R1, R3/R4, R6 written; R8/R9 basics verified onchain (chain IDs, token decimals). Evidence E1–E19.
- Contracts: `CeloTrustHook` and `SignedVerdictEvaluator`.
  - 60 unit/fuzz/invariant tests plus 4 Celo mainnet-fork tests, all green.
  - Slither: 0 high, 0 medium, 2 low (triaged).
- Decisions D-001 to D-009. Threat model drafted (T1–T18).
- SDK (`packages/sdk`): lifecycle, signed verdicts, verified reputation, receipts, verify. 11 tests.
- CLI (`agentescrow verify`) and indexer (SQLite + HTTP receipts/reputation/evidence page). 5 tests.
- `scripts/e2e-local.sh`: full flow on an anvil fork of Celo Sepolia with the real registries. **Passes in ~60s**, including CLI verify and indexer.

- Bridge (`packages/bridge`): MCP server with 12 tools (stdio + Streamable HTTP, keyless by default) and an A2A card. 7 tests.
- Reference agents (`agents/`), 11 tests:
  - `provider-rates` sells Mento rate snapshots, with an x402 `/quote`
  - `validator-basic` re-reads the oracle and signs and relays verdicts
  - `buyer-treasury` hires by verified reputation and falls back past dead providers
- `scripts/agents-demo.ts`: the honest job is approved and scored; the faulty provider's 5% skew is caught and rejected; the x402 `402` is checked against the real Sepolia facilitator; the ERC-8021 `agentescrow` tag is present on agent transactions. It also ran as three separate processes. The full `e2e-local.sh` prints `LOCAL STACK OK`.
- Research: R7 (x402) verified against Celo docs and live `/supported`. R14 done: the form fields are in `docs/research/R14-frontier-form.md`. `docs/application-draft.md` is written field by field (local only, gitignored: it holds KYC fields).
- R15/R16 written (ERC-8210 draft plus discussion thread; AgentFi ReputationHook review), and public `docs/related-work.md`. AgentFi's try/catch decoding finding was checked against our hook: it cannot brick our settlement. New threat-model entries T19 (expiry race, 3 new tests) and T20 (no revoke path). The application draft's `[VERIFY]` section is now filled in.
- Mainnet prep (nothing sent): `scripts/safe-batch.ts` (Safe Transaction Builder JSON), `scripts/check-admin.ts` (read-only preflight), `scripts/evidence-jobs.ts` (J1–J4 plus S1, staged jobs labelled), and `docs/runbook-mainnet.md`. All three tested on a local fork (E29, E30). `deploy-sepolia.sh` now runs preflight, e2e and evidence jobs.
- 3 more throwaway Sepolia keys (faulty provider, offline provider, relayer) are in `.env`.
- Raw-vs-verified explorer (`apps/explorer`, 4 tests) built from **all 30,186 mainnet ERC-8004 feedback entries**: the top-10 raters wrote 75%, 74% of rated agents have a single rater, 0 are escrow-backed. Spot-checked against the registry (E31). Written up in `docs/findings-raw-vs-verified.md` and the README.
- Decisions D-010 to D-013, evidence E20 to E31. Celopedia installed locally (gitignored).
- Explorer: the avg-value column is now computed per agent over its most common tag only, so scales don't mix (5 tests).
- Phase 5 drafts: `docs/demo-script.md` (90 s, captions) is committed. The upstream ERC-8183 post and the integrator outreach template are in `docs/outreach/`, local only (gitignored); Daniel edits and sends them.

### Gates
- G0: upstream tests pass ✅. R1/R3/R4/R6 notes ✅. Prezenti asked ✅ (already done by Daniel).
- G1: all tests green ✅. Fork test shows a real feedback write from the hook ✅. Threat model drafted ✅.
- G2: e2e passes on a **Sepolia fork** ✅ and on **live Celo Sepolia** ✅ (2026-12-12, E32–E33), including all evidence jobs.

### Blockers (human)
- Testnet CELO from faucet.celo.org for 7 Sepolia addresses (`node scripts/gen-testnet-keys.mjs` prints them).
- Self Agent ID registration: STRICT jobs need **three different passport holders** (client, provider, validator), see R6.
- Safe on Celo mainnet with a second signer.
- Application fields only Daniel can fill: team name, website, X handle, KarmaGAP profile, KYC name/email/country, logo, delivery address, "worked with" (formal engagements only), and past distribution examples.
- x402 API key from the x402.celo.org dashboard (only needed for the provider to *settle* paid quotes).

### Next
- `docs/architecture.md`; research R2, R5, R10–R13.
- Publish the explorer (GitHub Pages?) once Daniel approves.
- After G3: record the demo, post upstream, start integrator outreach with real mainnet links.

## 2026-12-12 (Day 2)

### Done
- Live Celo Sepolia: deployed (E32), `PREFLIGHT OK`, e2e passed, evidence jobs J1–J4 + S1 passed, `agentescrow verify` PASS for each (E33). README shows the addresses and the job table.
- Found and fixed RPC-lag failures that a single-node fork can't show (E34, D-014). `fund` now takes the agreed price, closing an SDK gap in the core's price protection.

### Next (needs Daniel)
- Mainnet: create the Safe (2 signers), create the mainnet agent wallets in his own terminal, and fund them. Get an `ETHERSCAN_API_KEY`. Find https hosting for the two providers. Then follow docs/runbook-mainnet.md.

## 2026-12-14 (Day 4)

### Done
- Mainnet prep (Daniel): MetaMask, 10.997 CELO from a friend, 7 agent wallets created in his own terminal and funded (all checked onchain), admin Safe 2-of-2 (E35), Etherscan key in `.env` (checked without printing it).
- Fixed an SDK bug that would have broken receipts, `verify` and the indexer about 28 h after any deploy (E36), with a regression test.
- Receipts site on GitHub Pages (D-015, E38) and `scripts/verify-sources.sh` (Blockscout, no key; E37).

### Next
- USDC for the buyer (friend converting on Binance; 3 USDC → AE_BUYER).
- Mainnet dry run (simulation, no keys), then Daniel broadcasts the deploy from his terminal.

## 2026-12-15 (Day 5)

### Done
- **Celo mainnet is live** (E40–E44):
  - The core, both hooks and the evaluator were deployed by a fresh deployer with no roles, and their sources are verified on Blockscout.
  - The 2-of-2 Safe executed the admin batch (hooks, USDC/USDT, validator; fees 0), and `check-admin.ts` reports PREFLIGHT OK.
- **Mainnet evidence run:** 2 completed jobs, 1 staged rejection, 1 staged expiry, and 1 STRICT revert. Every receipt passes the verify CLI, and the core holds 0 afterwards.
- **Fixes found on mainnet:**
  - job-event lookups chunked, plus a retry for lagging Forno nodes (Forno's log range is now 5000 blocks)
  - `--resume-j1/--resume-j4` on the evidence script
  - SDK `setAgentURI` and `scripts/set-agent-endpoint.ts`
  - the buyer retries its receipt check
- `scripts/verify-sources.sh` now uses Blockscout's v2 standard-input API, with constructor args taken from the broadcast.
- README: mainnet deployments and evidence tables.

### Next
- Permanent hosting for the reference provider and validator (the tunnels were temporary), then update the agents' endpoints.
- Self Agent ID registrations, then a STRICT completed job and a same-human revert.
- Fill the mainnet fields in the application and submit. Record the demo video.
- Publish the CLI/SDK to npm (needs Daniel's OK on the package name).


## 2026-12-16 (Day 6)

### Done
- **S2 same-human revert on mainnet** (job 6): two Self agents with one passport; the STRICT hook blocked `fund` with `SameHuman`.
- **npm:** `@agentescrow/sdk`, `@agentescrow/cli` and `@agentescrow/bridge` 0.1.0 published, with the mainnet deployment built in (D-016, E48). `npx -y @agentescrow/cli verify 2` passes from a clean machine.
- **KarmaGAP profile** created (E46). Application answers and budget drafted (local only).
- **Demo video:** 107 s, Daniel's voice-over, burned-in captions, real Blockscout captures and real CLI output. Built with HyperFrames; the working files are in the gitignored `video/` folder.

### Next
- Daniel uploads the video, fixes the form fields, and submits the application.
- A 5th settled job and permanent hosting for the reference agents.
- A STRICT completed job with three different people (volunteers).
