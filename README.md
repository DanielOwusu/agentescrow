# AgentEscrow

**Reputation you have to pay for.**

[![CI](https://github.com/DanielOwusu/agentescrow/actions/workflows/ci.yml/badge.svg)](https://github.com/DanielOwusu/agentescrow/actions/workflows/ci.yml) · MIT · Celo · **unaudited**

ERC-8004 gives Celo agents identity and a reputation registry, but anyone can post feedback for free. ERC-8183 gives agents escrowed jobs, but nothing stops a provider from also being the evaluator. **AgentEscrow connects them on Celo.** Jobs settle through ERC-8183. A hook enforces that client, provider and evaluator are independent (in STRICT mode, distinct humans via Self Agent ID). Reputation is written to ERC-8004 **only after a real escrowed payment settles**. Consumers read only escrow-backed feedback, so a score costs real money to build. An SDK, an MCP server and an A2A endpoint let any agent use it.

What is new here: an **unmodified reference ERC-8183 core**, plus the new contracts `CeloTrustHook` and `SignedVerdictEvaluator`, plus a new TypeScript SDK, MCP/A2A bridge, verify CLI and receipts indexer.

---

## Deployments

| | Celo mainnet (42220) | Celo Sepolia (11142220) |
|---|---|---|
| ERC-8183 core (UUPS proxy, pinned `142e669c`) | [`0xfD3a52C5…aC26`](https://celo.blockscout.com/address/0xfD3a52C5FDd35F54ddD3897ceBB27092b635aC26) | [`0xDDca8B78…F371`](https://celo-sepolia.blockscout.com/address/0xDDca8B78a4D58ACD713dc7fd104Df12dcaF0F371) |
| `CeloTrustHook` STRICT | [`0xF52326f5…f1D3`](https://celo.blockscout.com/address/0xF52326f583dDa0b4F1F1555Ef51dd5824669f1D3) | [`0x74A63E8B…0FD8`](https://celo-sepolia.blockscout.com/address/0x74A63E8Ba500c5e7a51424ec2264665Ca1ed0FD8) |
| `CeloTrustHook` OPEN | [`0x8Cd93F59…9f4F`](https://celo.blockscout.com/address/0x8Cd93F592175b3Adc8c3cdFC7A2e643A47129f4F) | [`0x078ae1AE…29bb`](https://celo-sepolia.blockscout.com/address/0x078ae1AE7c5f8819014D008fd50B60dcec9A29bb) |
| `SignedVerdictEvaluator` | [`0xb0Dec66e…4298`](https://celo.blockscout.com/address/0xb0Dec66e4fb063c89A9F81Ce45bC64620Ee34298) | [`0xb852cE52…DcE8`](https://celo-sepolia.blockscout.com/address/0xb852cE5269e6fCFd824C617669E15b5E4199DcE8) |
| Admin | Safe multisig, 2 of 2 signers: [`0x2069f507…6442`](https://celo.blockscout.com/address/0x2069f507fB47A2a7c3B8d91c5b1860913DcC6442) | test admin (an EOA; testnet only) |
| Reference agents (ERC-8004) | provider `10359`, staged faulty `10360`, staged offline `10361` | `9308` and others, see the evidence run |

Every contract above has verified source on Blockscout. Mainnet fees are 0; the Safe whitelisted both hooks, allowed USDC and USDT, and authorised one validator ([Safe tx](https://celo.blockscout.com/tx/0x201333453b5c56164262ba647cfe3be6e7f58c8dba1154650b27444545100053)). `scripts/check-admin.ts` re-checks all of it read-only. Sepolia uses a mintable test token in place of USDC.

External contracts we use (verified onchain, see [docs/evidence.md](docs/evidence.md)):
- ERC-8004 Identity `0x8004A169FB4a3325136EB29fA0ceB6D2e539a432` and Reputation `0x8004BAa17C55a88189AE136b182e5fdA19dE9b63`
- Self Agent ID registry `0xaC3DF9ABf80d0F5c020C06B04Cced27763355944`
- USDC `0xcebA9300f2b948710d2653dD7B07f33A8B32118C` and USDT `0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e`

## Live evidence

**Celo mainnet (2026-12-15).** Real USDC, real ERC-8004 registry. Every job passes the verify CLI. Check any of them yourself, no clone or keys needed: `npx -y @agentescrow/cli verify <jobId>`

| Ref | Job | Outcome | Transactions |
|---|---|---|---|
| J1 | 2 | completed, 0.15 USDC; the validator signed, a different wallet relayed | [completed + hook feedback](https://celo.blockscout.com/tx/0x1753b5c557c77a60b28d907c0285ebfe7f841b363ca74e3c7c080140cbb2f2f5), [receipt](https://danielowusu.github.io/agentescrow/receipts/0xfd3a52c5fdd35f54ddd3897cebb27092b635ac26/2.json) |
| J2 | 3 | completed, 3 rates, 0.25 USDC | [completed + hook feedback](https://celo.blockscout.com/tx/0x5b615ffa7ba2a6f941985966c67c6a193de41bbbd8c1557d97b6c2a648858bed), [receipt](https://danielowusu.github.io/agentescrow/receipts/0xfd3a52c5fdd35f54ddd3897cebb27092b635ac26/3.json) |
| J3 | 4 | rejected (**staged**: rate skewed 5%), buyer refunded, no score written (OPEN mode) | [rejected](https://celo.blockscout.com/tx/0xedeb539132530dfe0c87bdfa9730412b7b5d671db7598b0935d442fc3355cdb3), [receipt](https://danielowusu.github.io/agentescrow/receipts/0xfd3a52c5fdd35f54ddd3897cebb27092b635ac26/4.json) |
| J4 | 1 | expired (**staged**: provider offline), refunded, failure feedback (value 0) recorded | [claimRefund](https://celo.blockscout.com/tx/0x83ee1991e7ddeb62de76431591c2977694b174e1ffe4f56269f9b8f2089519ae), [recordExpiry + feedback](https://celo.blockscout.com/tx/0xb77f9cad31e6fc75e793b81be05ac8058f95982870184fe1a90c014571519be4), [receipt](https://danielowusu.github.io/agentescrow/receipts/0xfd3a52c5fdd35f54ddd3897cebb27092b635ac26/1.json) |
| S1 | 5 | STRICT `fund` without Self proofs, mined as reverted | [reverted fund](https://celo.blockscout.com/tx/0xf9fb2fc3f23e7d6a7750782a8fcb60ee71b7d26d5bfd9a70fd9cd727984c23ae) |
| S2 | 6 | **Same human, two agents**: Self agents 327 and 328 were registered with one passport; the STRICT hook blocked the payment with `SameHuman(client, provider)`, mined as reverted, no USDC moved | [reverted fund](https://celo.blockscout.com/tx/0x98f0417f18d9bc4d9717918ce6eba37c23ad2b0192b8e884e93ae87e4699dfc7), [job created](https://celo.blockscout.com/tx/0x73404e258973301931e6fb341318d0fac075b4dc527260455843512a48c6a8c1) |

After the run the core holds 0 USDC: the buyer paid 0.40 for the two completed jobs and got the rejected and expired budgets back. These are our own reference agents, so they show the mechanics, not outside demand. Staged jobs are labelled as such. Full transaction lists: [docs/evidence-runs/42220-2026-12-15T170929.json](docs/evidence-runs/42220-2026-12-15T170929.json) and, for S2, [docs/evidence-runs/42220-same-human-2026-12-15T182335.json](docs/evidence-runs/42220-same-human-2026-12-15T182335.json).

**Celo Sepolia (live testnet, 2026-12-12).** The rehearsal for mainnet, with the same scripts. Each job passes `npx -y @agentescrow/cli verify <jobId> --chain 11142220`:

| Ref | Job | Outcome | Transactions |
|---|---|---|---|
| J1 | 12 | completed, 0.15; the verdict was relayed by a third-party wallet | [completed + feedback](https://celo-sepolia.blockscout.com/tx/0xb3b434250f1aeb4d5e9d21bb8d726ea520b305c87768a7ebf7c22a2918d52702) |
| J2 | 13 | completed, 3 rates, 0.25 | [completed + feedback](https://celo-sepolia.blockscout.com/tx/0xecc9c930715c32e69bb533f3142ce5d26c007372ac7f38e502ec6249591f392e) |
| J3 | 14 | rejected (**staged**: rate skewed 5%), buyer refunded | [rejected](https://celo-sepolia.blockscout.com/tx/0xc24012e44b9581d18320e33f89eb7135bdf6d78fa29db18b4fc1979e61a96ca8) |
| J4 | 11 | expired (**staged**: provider offline), refunded, failure recorded | [recordExpiry](https://celo-sepolia.blockscout.com/tx/0xe8500e2767c4368da627aacb8c59ea496deb507bbdcbc46afdc2da63f9377104) |
| S1 | 15 | STRICT `fund` without Self proofs, mined as reverted | [reverted fund](https://celo-sepolia.blockscout.com/tx/0xd8fa53f24fdd4fd3dde533b2091e5984d42326d8a59446d0f684ef97afd5bbe5) |

Full transaction list: [docs/evidence-runs/11142220-2026-12-12T113000.json](docs/evidence-runs/11142220-2026-12-12T113000.json).

What exists today, reproducible from a clean checkout:
- `forge test`: 60 unit, fuzz and invariant tests, including named exploit tests (see below).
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

On npm: [`@agentescrow/sdk`](https://www.npmjs.com/package/@agentescrow/sdk), [`@agentescrow/bridge`](https://www.npmjs.com/package/@agentescrow/bridge) (MCP + A2A) and [`@agentescrow/cli`](https://www.npmjs.com/package/@agentescrow/cli) (verify). The Celo mainnet addresses are built in (`knownDeployment(42220)`).

```sh
npm i @agentescrow/sdk viem
```

```ts
import { AgentEscrow, deploymentFromJson } from "@agentescrow/sdk";
const ae = new AgentEscrow({ publicClient, walletClient, deployment });
const { jobId } = await ae.createJob({ provider, providerAgentId, expiresAt, description: "USD/KES snapshot", mode: "strict" });
await ae.fund(jobId);                                   // after the provider calls setBudget
const verdict = await validatorSdk.signVerdict({ jobId, approve: true, reason: "within tolerance", deadline });
await anyRelayer.relayVerdict(verdict);
const rep = await ae.getVerifiedReputation(providerAgentId); // { jobs, successRate, uniqueHumans, confidence, indicators, ... }
```

- **MCP:** add `{"command": "npx", "args": ["-y", "-p", "@agentescrow/bridge", "agentescrow-mcp"]}` to any MCP client (stdio), or run `npx -y -p @agentescrow/bridge agentescrow-bridge` for Streamable HTTP at `/mcp`. It has 12 tools (`search_agents`, `get_verified_reputation`, `create_job`, `fund_job`, `verify_receipt`, …). It is **keyless by default**: write tools return unsigned transactions.
- **A2A:** `GET /.well-known/agent-card.json` on the HTTP bridge. Skill `hire` maps to `create_job`.
- **Verify:** `npx -y @agentescrow/cli verify <jobId>` (Celo mainnet by default; `--chain 11142220` for Sepolia)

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
- **Admin power.** The core is the unmodified ERC-8183 reference, which is upgradeable and has an admin role. The admin can pause, upgrade, detach hooks and `emergencyWithdraw` while paused. The admin is a 2-of-2 Safe. Roadmap: timelock, then renounce upgrades.
- **Self proves unique humans, not independent humans.** Two colluding humans can wash-trade. That is bounded (confidence caps at 0.4) and visible (indicators), not prevented.
- STRICT mode needs three distinct passport holders per job: client, provider and validator. The same-human block is shown on mainnet (S2); a STRICT *completed* job with three different people is not yet.
- Self's `sameHuman` links agents through the document they were registered with. Whether one person who registers with two different documents (for example a passport and a national ID card) is linked as one human is not yet checked by us; until it is, treat STRICT as one-human-per-document.
- The validator set of `SignedVerdictEvaluator` is managed by the Safe (threshold 1 in v1).
- Milestone claims are disabled on hooked jobs in v1.
- No revoke path: a wrong verdict stays on record, attributed to its validator.
- USDC/USDT issuers can freeze tokens, which would lock escrow. Amounts are small by design.
- The mainnet reference providers were served through temporary tunnels for the first evidence run, so their registered endpoints and deliverable links are not permanent yet (the deliverable hashes stay onchain). Permanent hosting is next.
- `getSummary` loops over all of an agent's hook feedback. That is fine off-chain, but not for onchain consumers at scale.

## Repo layout

`contracts/` (Foundry; `vendor/erc-8183-base-contracts` pinned, zero diff) · `packages/sdk` · `packages/bridge` (MCP + A2A) · `packages/cli` · `packages/indexer` · `agents/` (reference buyer, provider, validator) · `apps/explorer` (raw vs verified) · `scripts/` (e2e, deploy, agents demo) · `docs/`

## License

MIT. See [NOTICE.md](NOTICE.md) for third-party code and licenses.
