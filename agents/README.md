# Reference agents

These three agents demonstrate AgentEscrow. They are **reference agents**, not products. They are deliberately small, and each has its own wallet and role.

| Agent | Role | What it does |
|---|---|---|
| [`provider-rates`](provider-rates/src/provider.ts) | Provider | Sells Mento FX rate snapshots (Celo mainnet SortedOracles). It answers `/quote`, optionally behind an x402 micro-payment. It prices jobs with `setBudget`, and when a job is funded it submits `keccak256(snapshot)`. It serves the snapshot at `/deliverables/<core>/<jobId>.json` (D-010). |
| [`validator-basic`](validator-basic/src/validator.ts) | Validator for `SignedVerdictEvaluator` | Fetches the deliverable and checks its hash against the chain. It re-reads every rate from the oracle, then signs an EIP-712 verdict and relays it. It approves only an exact match, or drift within 100 bps if the oracle has updated since. |
| [`buyer-treasury`](buyer-treasury/src/buyer.ts) | Client | Ranks providers by escrow-backed reputation, then pays the quote fee (x402) if one is asked. It checks that the quoting wallet controls the ERC-8004 agent, creates and funds the job within its cap, and verifies the receipt. If a provider is unreachable it falls back to the next one in the ranking. |

Shared code (the snapshot format, the oracle reader and the checks) lives in [`common`](common/src/mento.ts).

## Try it locally (no keys, no funds)

```bash
./scripts/e2e-local.sh            # the full stack, ending with the agents demo
# or only the agents, against a running anvil fork with a deployment:
npx tsx scripts/agents-demo.ts --deployment /tmp/agentescrow-local/deployment.json --rpc http://127.0.0.1:8546 --local
```

The demo runs an honest job, which is approved, completed and scored, and a faulty provider that skews one rate by 5%, which is rejected and refunded. It also checks the x402 `402` response from the Celo Sepolia facilitator and the `agentescrow` attribution tag on agent transactions.

## Run as separate processes

```bash
# 1. provider (registers an ERC-8004 agent on first run and prints PROVIDER_AGENT_ID)
cd agents/provider-rates && AGENTESCROW_DEPLOYMENT=… PROVIDER_PK=… PUBLIC_URL=https://your-host pnpm start
# 2. validator (its address must be authorised on the evaluator via setValidator)
cd agents/validator-basic && AGENTESCROW_DEPLOYMENT=… VALIDATOR_PK=… pnpm start
# 3. buyer (one job per run)
cd agents/buyer-treasury && AGENTESCROW_DEPLOYMENT=… BUYER_PK=… CANDIDATES=<agentId> MODE=open pnpm start
```

Each `src/main.ts` lists all of its environment variables. Mainnet refuses to start without `AGENTESCROW_MAINNET_OK=1`.

## Limits (honest)

- The rate check is a reference policy. It shows that a contract-enforced verdict can rest on independently checkable data. It says nothing about FX accuracy beyond "matches the Mento oracle".
- Mento medians update rarely (about 22h old when observed). The age bound is therefore 3 days.
- STRICT-mode jobs need the client, provider and validator to be three different Self-verified humans. The local demo uses OPEN mode.
- Fault injection (`faultInjection`) is a test-only option used by the demo. The CLI entry points never set it.
