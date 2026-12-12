# AgentEscrow

**Reputation you have to pay for.**

[![CI](https://github.com/DanielOwusu/agentescrow/actions/workflows/ci.yml/badge.svg)](https://github.com/DanielOwusu/agentescrow/actions/workflows/ci.yml) · MIT · Celo · **unaudited**

ERC-8004 gives Celo agents identity and a reputation registry, but anyone can post feedback for free. ERC-8183 gives agents escrowed jobs, but nothing stops a provider from also being the evaluator. **AgentEscrow connects them on Celo.** Jobs settle through ERC-8183. A hook enforces that client, provider and evaluator are independent (in STRICT mode, distinct humans via Self Agent ID). Reputation is written to ERC-8004 **only after a real escrowed payment settles**. Consumers read only escrow-backed feedback, so a score costs real money to build. An SDK, an MCP server and an A2A endpoint let any agent use it.

What is new here: an **unmodified reference ERC-8183 core**, plus the new contracts `CeloTrustHook` and `SignedVerdictEvaluator`, plus a new TypeScript SDK, MCP/A2A bridge, verify CLI and receipts indexer.

---

## Deployments

| | Celo mainnet (42220) | Celo Sepolia (11142220) |
|---|---|---|
| ERC-8183 core (UUPS proxy, pinned `142e669c`) | _not deployed yet_ | _pending testnet funds_ |
| `CeloTrustHook` STRICT | _not deployed yet_ | _pending_ |
| `CeloTrustHook` OPEN | _not deployed yet_ | _pending_ |
| `SignedVerdictEvaluator` | _not deployed yet_ | _pending_ |
| Admin | Safe multisig (2 signers), to be created | test admin |

External contracts we use (verified onchain, see [docs/evidence.md](docs/evidence.md)):
- ERC-8004 Identity `0x8004A169FB4a3325136EB29fA0ceB6D2e539a432` and Reputation `0x8004BAa17C55a88189AE136b182e5fdA19dE9b63`
- Self Agent ID registry `0xaC3DF9ABf80d0F5c020C06B04Cced27763355944`
- USDC `0xcebA9300f2b948710d2653dD7B07f33A8B32118C` and USDT `0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e`

## Live evidence

Mainnet jobs will be listed here (settled, rejected, expired, plus the hook's feedback transactions) with Blockscout links. Each one can be checked with `npx agentescrow verify <jobId>`.

What exists today, reproducible from a clean checkout:
- `forge test`: 57 unit, fuzz and invariant tests, including named exploit tests (see below).
- `forge test --match-path "test/fork/*" --fork-url https://forno.celo.org`: against the **real** Celo mainnet ERC-8004 registry, the hook's feedback write is accepted, real USDC settles, and the operator-dodge guard holds.
- `./scripts/e2e-local.sh`: full flow on a fork of Celo Sepolia with the real registries. It covers register agent → create → budget → fund → submit → validator-signed verdict relayed by a third party → settle → escrow-backed feedback → independent verify, plus a rejection, an expiry, a STRICT-mode guard, the CLI, the indexer, and a stock MCP client over HTTP. It ends with the [reference agents](agents/README.md): a buyer hires an honest rates provider (approved, scored) and a faulty one (the validator catches a 5% skew, so the job is rejected and refunded), plus an x402 `402` check against Celo's Sepolia facilitator.

## Why it matters: raw vs verified

On Celo mainnet today, the ERC-8004 registry holds **30,186 feedback entries for 7,807 agents**:
- **75% were written by just 10 addresses.**
- **74% of rated agents have exactly one rater.**
- **None are escrow-backed.**

That isn't proof of abuse, since monitoring and test tools write feedback too. But a consumer can't tell any of it from paid outcomes. See the [finding](docs/findings-raw-vs-verified.md) and the static [explorer](apps/explorer/); both are reproducible from chain data.

## How it works

```
 Buyer agent ──► SDK / MCP / A2A bridge ◄── any MCP or A2A client
                       │
         reads         │          job txs
   ┌───────────────────┴────────────────────┐
   ▼                                        ▼
 ERC-8004 Identity / Reputation       ERC-8183 core (unmodified)
 Self Agent ID registry                     │ beforeAction / afterAction
   ▲          ▲                             ▼
   │          └──── sameHuman checks ── CeloTrustHook ── writes feedback (msg.sender = hook)
   │
 SignedVerdictEvaluator: validators sign EIP-712 verdicts, anyone relays
 Indexer → receipts JSON, evidence page · verify CLI recomputes everything from chain data
```

1. The client creates a job on the ERC-8183 core with `hook = CeloTrustHook` and the provider's ERC-8004 agent ID.
2. The provider sets the price (`setBudget`). The client funds it. At `fund` the hook checks:
   - roles are pairwise distinct (the core doesn't enforce client≠evaluator)
   - the agent ID belongs to the provider
   - the hook is not an operator of the agent
   - in STRICT mode: the evaluator is allowlisted, and client and provider are distinct, fresh Self-verified humans
3. The provider submits a deliverable hash.
4. A validator signs a verdict off-chain, and anyone relays it through `SignedVerdictEvaluator`. In STRICT mode the hook checks that the validator is a different human from client and provider.
5. The core pays out or refunds. The hook emits `JobOutcome` and then writes ERC-8004 feedback (`successRate` / `erc8183-escrow`, value 100 or 0) inside a gas-capped try/catch, so **settlement never depends on the registry**.
6. On expiry, anyone calls `hook.recordExpiry(jobId)` after `claimRefund`. Expiring while Funded is the provider's fault (value 0). Expiring while Submitted is the evaluator's fault, and no penalty is written.

Receipt hash, recomputable by anyone:
`keccak256(abi.encode(core, jobId, client, provider, evaluator, token, budget, deliverable, terminalStatus, settledAt))`

## Standards map

| Standard | Role here |
|---|---|
| ERC-8183 (Agentic Commerce) | Job escrow and state machine. Reference implementation, unmodified, pinned |
| ERC-8004 (Trustless Agents) | Agent identity, and the reputation registry the hook writes to |
| Self Agent ID | Proof of unique human; `sameHuman` blocks one person from playing two roles |
| x402 | Instant micro-payments for provider quotes (reference agents; Celo facilitator) |
| ERC-8021 attribution | Every reference-agent transaction carries the `agentescrow` code |
| MCP, A2A | Agent interfaces to all of the above |

## Use it

```ts
import { AgentEscrow, deploymentFromJson } from "@agentescrow/sdk";
const ae = new AgentEscrow({ publicClient, walletClient, deployment });
const { jobId } = await ae.createJob({ provider, providerAgentId, expiresAt, description: "USD/KES snapshot", mode: "strict" });
await ae.fund(jobId);                                   // after the provider calls setBudget
const verdict = await validatorSdk.signVerdict({ jobId, approve: true, reason: "within tolerance", deadline });
await anyRelayer.relayVerdict(verdict);
const rep = await ae.getVerifiedReputation(providerAgentId); // { jobs, successRate, uniqueHumans, confidence, indicators, ... }
```

- **MCP:** `AGENTESCROW_DEPLOYMENT=contracts/deployments/42220.json npx tsx packages/bridge/src/stdio.ts`, or `src/http.ts` for Streamable HTTP. It has 12 tools (`search_agents`, `get_verified_reputation`, `create_job`, `fund_job`, `verify_receipt`, …). It is **keyless by default**: write tools return unsigned transactions.
- **A2A:** `GET /.well-known/agent-card.json` on the HTTP bridge. Skill `hire` maps to `create_job`.
- **Verify:** `npx agentescrow verify <jobId> --deployment contracts/deployments/42220.json`

## Verified reputation formula

Scored jobs are `JobOutcome` events with `scored = true` from AgentEscrow hooks: escrow-backed, budget ≥ `minFeedbackBudget`, agent bound to the provider. `successRate = successes / jobs`. `confidence = min(1, uniqueHumans / 5)` when client humans resolve through Self Agent ID; otherwise `min(1, uniqueCounterparties / 5)`. Two colluding humans therefore cap their own confidence at 0.4. The SDK also publishes collusion indicators: evaluator concentration, top-counterparty share, reciprocal pairs and burst rate.

## Quality signals

- Tests:
  - Hook unit tests cover every gate and every skipped/failed feedback path.
  - Fuzz tests cover budgets, expiries, role combinations and garbage signatures.
  - Invariants: the hook never holds funds; at most one feedback per job; `recorded` is monotonic; core balance equals open escrow; terminal jobs are always recorded.
- Named exploit tests, each showing the exploit and then the fix:
  - untrusted evaluator forging feedback
  - foreign or burner agent ID
  - operator dodge (making the hook an NFT operator to block negative feedback)
  - same-human client/provider and validator/provider
  - gas starvation of the feedback call
- Failure injection: a reverting registry and a gas-burning registry. Settlement still succeeds in both.
- Slither: 0 high, 0 medium. 2 low, triaged in [docs/security/slither.md](docs/security/slither.md).
- [Threat model](docs/threat-model.md) · [Related work](docs/related-work.md) · [Decision log](docs/decisions.md) · [Evidence log](docs/evidence.md) · [Research notes](docs/research/)

Built with Claude Code and reviewed by a human. See the decision log and tests.

## Who uses it

No outside integrators yet. This section will list them with their own transaction links.

## Limitations (read before trusting)

- **Unaudited.** An independent review is planned after the grant.
- **Admin power.** The core is the unmodified ERC-8183 reference, which is upgradeable and has an admin role. The admin can pause, upgrade, detach hooks and `emergencyWithdraw` while paused. The admin will be a 2-signer Safe. Roadmap: timelock, then renounce upgrades.
- **Self proves unique humans, not independent humans.** Two colluding humans can wash-trade. That is bounded (confidence caps at 0.4) and visible (indicators), not prevented.
- STRICT mode needs three distinct passport holders per job: client, provider and validator.
- The validator set of `SignedVerdictEvaluator` is managed by the Safe (threshold 1 in v1).
- Milestone claims are disabled on hooked jobs in v1.
- No revoke path: a wrong verdict stays on record, attributed to its validator.
- USDC/USDT issuers can freeze tokens, which would lock escrow. Amounts are small by design.
- `getSummary` loops over all of an agent's hook feedback. That is fine off-chain, but not for onchain consumers at scale.

## Repo layout

`contracts/` (Foundry; `vendor/erc-8183-base-contracts` pinned, zero diff) · `packages/sdk` · `packages/bridge` (MCP + A2A) · `packages/cli` · `packages/indexer` · `agents/` (reference buyer, provider, validator) · `apps/explorer` (raw vs verified) · `scripts/` (e2e, deploy, agents demo) · `docs/`

## License

MIT. See [NOTICE.md](NOTICE.md) for third-party code and licenses.
