# Mainnet runbook

Every step that touches Celo mainnet is signed by Daniel. Admin actions go through the Safe; agent wallets use small, scoped keys that he sets in his own shell. Claude Code prepares and checks; it never holds a mainnet key.

**Rule:** every script below must already have passed on Celo Sepolia (`./scripts/deploy-sepolia.sh` runs the same preflight, e2e and evidence-jobs scripts). Do not skip that.

## 0. Before you start

| | Item | Who |
|---|---|---|
| ☑ | Sepolia run passed: `PREFLIGHT OK`, the e2e and `EVIDENCE JOBS OK`, logged in `docs/evidence.md` E32–E33 (2026-12-12) | done |
| ☐ | A Safe on Celo mainnet (app.safe.global, which Celo's wallet docs list) with 2 signers, threshold 2 | Daniel |
| ☐ | Wallets: run `node scripts/gen-mainnet-keys.mjs` **in your own terminal**. It writes the keys to `~/.agentescrow/mainnet.env` (mode 600, outside the repo) and prints only addresses. Fund: deployer 2.5 CELO, buyer 0.8 CELO + 2 USDC, provider 0.5, faulty and offline providers 0.25 each, validator 0.15, relayer 0.2 (about 5 CELO in all). These are live Sepolia costs scaled to the ~200 gwei mainnet gas price on 2026-12-12; re-check with `cast gas-price --rpc-url https://forno.celo.org` | Daniel |
| ☐ | `ETHERSCAN_API_KEY` for source verification (Celo docs: `forge verify-contract --chain-id 42220 …`) | Daniel |
| ☐ | Public https origins for the provider and the staged-faulty provider (they serve deliverables), e.g. a small VPS or a tunnel to the machine running the script | Daniel |
| ☐ | Self Agent ID registrations, only for STRICT jobs: three different passport holders (client, provider, validator) | Daniel plus volunteers |

## 1. Deploy (deployer key, no admin powers)

```bash
cd contracts
ADMIN=0x2069f507fB47A2a7c3B8d91c5b1860913DcC6442 TREASURY=0x2069f507fB47A2a7c3B8d91c5b1860913DcC6442 VALIDATORS= \
  RECEIPTS_BASE_URL=https://danielowusu.github.io/agentescrow \
  forge script script/DeployAgentEscrow.s.sol --rpc-url https://forno.celo.org \
  --private-key $DEPLOYER_PK --broadcast --slow
```

Dry run first (no key, sends nothing): the same command with `--sender 0xEb5823e32fA17aC41b073E020AAa192E19aD94C4` instead of `--private-key … --broadcast --slow`. Delete the simulated `deployments/42220.json` afterwards. Result on 2026-12-14 (E39): 5 contracts, 13.72M gas limit, receipts URL present in both hooks.

**Deployer balance: at least 4 CELO.** forge sends each tx with max fee = 2 × base fee (400 gwei at a 200 gwei base fee), and the chain requires `gasLimit × maxFee` in the balance for every tx. With 2.5 CELO the second hook would fail. Actual spend is about 2.1–2.7 CELO; sweep the rest back afterwards.

- `DEPLOY_MOCK_TOKEN` is refused on mainnet. The token list is USDC and USDT.
- Because ADMIN ≠ deployer, the script does **no** admin setup. It writes `deployments/42220.json` and prints the Safe calls.
- Leave `VALIDATORS` empty here. Validators are authorised by the Safe in step 2.

`RECEIPTS_BASE_URL` is permanent: the hook has no setter (D-015). Check it in the dry-run output before broadcasting.

Verify the sources (core implementation, proxy, both hooks, evaluator). Blockscout needs no key; `--etherscan` also submits to Etherscan/Celoscan with `ETHERSCAN_API_KEY` from `.env`. Etherscan's free tier for Celo mainnet has a shared daily cap (E37), so retry that part after 00:00 UTC if it says the limit is reached:

```bash
./scripts/verify-sources.sh contracts/deployments/42220.json [--etherscan]
```

It must end with `SOURCES VERIFIED`. The flags were tested on Celo Sepolia (E37). Record every address and verification link in `docs/evidence.md`.

## 2. Admin setup through the Safe

```bash
npx tsx scripts/safe-batch.ts --deployment contracts/deployments/42220.json --safe <SAFE> --validators <VALIDATOR>
```

This writes `contracts/script/safe/42220-admin-setup.json`, with these calls:
- `setHookWhitelist` for both hooks
- `setPaymentTokenAllowed` for USDC and USDT
- `setValidator` for the validator

Fees stay 0. Import the file into the Safe Transaction Builder and check that each decoded call matches the printed list. Then both signers sign.

## 3. Preflight (read-only)

```bash
npx tsx scripts/check-admin.ts --deployment contracts/deployments/42220.json --validators <VALIDATOR>
```

Must end with `PREFLIGHT OK`. It checks:
- the proxy implementation and pin
- the Safe holds both admin roles and the deployer holds none
- the admin is a contract
- fees are 0 and the core is not paused
- the hook whitelist and token allowlist (6 decimals)
- each hook's registries, mode and `minFeedbackBudget`
- the STRICT trusted evaluator
- the evaluator's core binding, admin and validators

## 4. Evidence jobs (agent keys)

```bash
export AGENTESCROW_MAINNET_OK=1
set -a; source ~/.agentescrow/mainnet.env; set +a   # AE_*_PK and DEPLOYER_PK, from gen-mainnet-keys.mjs
export PROVIDER_URL=https://<provider-host> FAULTY_PROVIDER_URL=https://<faulty-host>   # must reach ports 8811 / 8812
npx tsx scripts/evidence-jobs.ts --deployment contracts/deployments/42220.json --i-have-daniels-approval --strict-revert
```

What it produces:

| Ref | Job | Cost to the buyer |
|---|---|---|
| J1 | completed, 1 rate, verdict relayed by a third party | 0.15 USDC |
| J2 | completed, 3 rates | 0.25 USDC |
| J3 | rejected, **staged** (skewed rate) | refunded |
| J4 | expired, **staged** (offline provider) | refunded |
| S1 | a STRICT `fund` without Self proofs, mined as a reverted tx | gas only |

- About 1 USDC moves in total.
- The script writes `docs/evidence-runs/42220-<time>.json` and prints the Markdown rows for `docs/evidence.md`.
- Keep the staged labels.
- Then check each job independently: `npx agentescrow verify <jobId> --deployment contracts/deployments/42220.json`.

Not covered by the script (manual, when possible):
- **STRICT completed job:** needs three Self-verified humans. Run `buyer-treasury` with `MODE=strict` against the provider and validator.
- **Same-human revert:** one person registers two agent wallets under one passport (Self allows up to 10 per human on mainnet) and tries client = provider = that human. `fund` must revert with `SameHuman`.
- **More jobs over the following days:** different amounts and rate sets, and later outside integrators. Never repeat identical jobs to inflate counts.

## 5. After

- Run the `agents/` reference agents as services (provider and validator) so outside builders can hire them.
- Point the indexer at mainnet and publish receipts at `RECEIPTS_BASE_URL`.
- Update the README deployments table and live evidence, and `docs/PROGRESS.md`.

## If something goes wrong

- Wrong admin or config: do not use the deployment. Deploy again (contracts are cheap) and record why in `docs/decisions.md`.
- A job stuck in Funded or Submitted: `claimRefund` after expiry is permissionless, and the hook cannot block it.
- An emergency: the Safe can `pause`. `emergencyWithdraw` only works while paused, and it is a documented admin power.
