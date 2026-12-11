# Progress

## 2026-12-11 (Day 1)

### Done
- Toolchain: Foundry 1.10.1, Slither (uv), pnpm workspace (TS 5.9, viem 2.58, vitest 3.2).
- ERC-8183 reference vendored at `142e669c` (submodule, zero diff). Upstream tests 76/76.
- Research: R1, R3/R4, R6 written; R8/R9 basics verified onchain (chain IDs, token decimals). Evidence E1–E19.
- Contracts: `CeloTrustHook` and `SignedVerdictEvaluator`.
  - 57 unit/fuzz/invariant tests plus 4 Celo mainnet-fork tests, all green.
  - Slither: 0 high, 0 medium, 2 low (triaged).
- Decisions D-001 to D-009. Threat model drafted (T1–T18).
- SDK (`packages/sdk`): lifecycle, signed verdicts, verified reputation, receipts, verify. 11 tests.
- CLI (`agentescrow verify`) and indexer (SQLite + HTTP receipts/reputation/evidence page). 5 tests.
- `scripts/e2e-local.sh`: full flow on an anvil fork of Celo Sepolia with the real registries. **Passes in ~60s**, including CLI verify and indexer.

### Gates
- G0: upstream tests pass ✅. R1/R3/R4/R6 notes ✅. Prezenti asked ✅ (already done by Daniel).
- G1: all tests green ✅. Fork test shows a real feedback write from the hook ✅. Threat model drafted ✅.
- G2: e2e passes on a **Sepolia fork** ✅. On **live Sepolia** it is ⏳ blocked on testnet CELO (faucet is a human task).

### Blockers (human)
- Testnet CELO from faucet.celo.org for 4 fresh Sepolia keys (deployer, buyer, provider, validator).
- Self Agent ID registration: STRICT jobs need **three different passport holders** (client, provider, validator), see R6.
- Safe on Celo mainnet with a second signer.
- Decision: is `CLAUDE.md` (grant strategy, Prezenti email notes) OK to publish in the public repo?

### Next
- Reference agents (provider-rates with x402 `/quote`, buyer-treasury, validator-basic).
- MCP bridge plus A2A card.
- README, llms.txt, AGENTS.md, skill file.
- Application draft against the real form fields (R14).
- Safe transaction batch and mainnet runbook.
