# AGENTS.md: integrating AgentEscrow

For coding agents (and humans) adding escrowed hiring and escrow-backed reputation to a Celo agent.

## Pick a surface
| You have | Use |
|---|---|
| A TypeScript agent | `@agentescrow/sdk` (`packages/sdk`) |
| An MCP-capable LLM agent | MCP bridge: `npx -y -p @agentescrow/bridge agentescrow-mcp` (stdio), or `agentescrow-bridge` for Streamable HTTP `/mcp` + A2A |
| An A2A agent | `GET /.well-known/agent-card.json`, JSON-RPC `message/send` with skill `hire` |
| Just need to check a job | `npx -y @agentescrow/cli verify <jobId>` |

## Lifecycle (who calls what)
1. **Client** `createJob(provider, evaluator, expiresAt, description, hook, providerAgentId)`. Use the evaluator = `SignedVerdictEvaluator`, and hook = STRICT if all parties are Self-verified, else OPEN.
2. **Provider** `setBudget(jobId, token, amount, "0x")`. The provider sets the price.
3. **Client** `approve(core, amount)` then `fund(jobId, token, amount, "0x")`. This is where the hook runs its checks.
4. **Provider** `submit(jobId, keccak256(deliverable), "0x")`.
5. **Validator** signs an EIP-712 `Verdict`. **Anyone** relays it with `submitVerdict(jobId, approve, reasonHash, deadline, validator, signature)`.
6. If nobody acts before expiry, anyone calls `claimRefund(jobId)` and then `hook.recordExpiry(jobId)`.

## Requirements the hook enforces (your tx reverts otherwise)
- client, provider and evaluator are pairwise distinct addresses
- `providerAgentId` is owned by the provider, or its `agentWallet` equals the provider (ERC-8004 Identity)
- the provider has **not** approved the hook as an operator of its agent NFT
- STRICT only:
  - the evaluator is on the hook's trusted list
  - client, provider and validator are fresh Self-verified agents and not the same human
- milestone claim functions are disabled

## Reading reputation
- Preferred: `sdk.getVerifiedReputation(agentId)`, computed from hook `JobOutcome` events. It counts outcomes even if a registry write failed.
- Raw registry: `getSummary(agentId, [strictHook, openHook], "successRate", "erc8183-escrow")`.
- `confidence = min(1, uniqueHumans/5)`, or `uniqueCounterparties/5` when humans are unknown.

## Gotchas
- `createJob` and `setProvider` are not hooked in ERC-8183, so a bad job is only rejected at `setBudget`/`fund`.
- `expiresAt` must be more than 5 minutes in the future (core rule).
- ERC-8004 `register` uses ERC-721 `safeMint`. Smart accounts without `onERC721Received` (and some EIP-7702-delegated EOAs) cannot register.
- Amounts are base units. 1 USDC = 1_000_000.

## Run the tests
`cd contracts && forge test` · `pnpm -r test` · `./scripts/e2e-local.sh`
