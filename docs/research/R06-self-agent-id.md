# R6: Self Agent ID

**Sources:** `selfxyz/self-agent-id` @ `602d2da79fffde1d14883e14dd7b67cf2b829a49` (`contracts/src/SelfAgentRegistry.sol`, `interfaces/IERC8004ProofOfHuman.sol`, `deployments/registry.json`, README). Onchain reads via Forno, 2026-12-11.

## Findings
- `SelfAgentRegistry` (UUPS, ERC-721 "Self Agent ID") is a **separate registry** from the reference ERC-8004 Identity Registry. Agent IDs differ between the two.
  - Mainnet proxy `0xaC3DF9ABf80d0F5c020C06B04Cced27763355944` (impl `0xBe81Bd95…4c66` per registry.json)
  - Sepolia proxy `0x043DaCac8b0771DD5b444bCC88f2f8BBDBEdd379`
  - Both verified onchain: code present, `name()` = "Self Agent ID".
- Address → Self agentId: `getAgentId(bytes32 agentKey)` with `agentKey = bytes32(uint256(uint160(agentAddress)))`. `isVerifiedAgent(agentKey) → bool`.
- `sameHuman(uint256 a, uint256 b) → bool`: true only if both have a human proof and share a nonzero nullifier.
- `hasHumanProof(agentId)`, `isProofFresh(agentId)` (proofs expire, see `proofExpiresAt`), `getHumanNullifier(agentId)`, `getAgentCountForHuman(nullifier)`, `getAgentsForNullifier(nullifier)`.
- `maxAgentsPerHuman()`: **mainnet = 10**, Sepolia = 0 (unlimited).
- Governance: Self security multisig 3/5, operations 2/5. Self can upgrade the registry, which is a trust assumption.

## Implications
1. The hook works on addresses. For each role address `a`, it calls `id = getAgentId(bytes32(uint256(uint160(a))))`. Then it requires `id != 0`, `isProofFresh(id)`, and `!sameHuman(idX, idY)` for every pair.
2. **One person cannot run all three roles in STRICT mode.** Daniel's own three agents would be same-human and correctly rejected. Real STRICT mainnet jobs need three different passport holders (client, provider, validator). Evidence plan: (a) a reverted same-human tx proving the guard works, (b) STRICT jobs with 2 more volunteers, (c) OPEN-mode jobs for volume.
3. The evaluator in STRICT is our `SignedVerdictEvaluator` contract, which has no passport. Independence is checked on the **validator signer**: the evaluator passes `abi.encode(validator)` as `optParams` to `complete`/`reject`, and the hook (which trusts only allowlisted evaluators) checks `sameHuman(validator, client)` and `sameHuman(validator, provider)` at verdict time.

## Open items
- Registration flow (Self app passport scan → agent key) is a human task. Check whether a testnet mock passport flow exists for Sepolia.
- Confirm on Sepolia that `isProofFresh` behaves as read, using a fork test.
