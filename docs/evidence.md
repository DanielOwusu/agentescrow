# Evidence log

Every claim the code or the application depends on, with where it was checked. Onchain reads used `cast` against Forno (`https://forno.celo.org`, `https://forno.celo-sepolia.celo-testnet.org`).

## Verified facts

| # | Claim | Source | Date |
|---|---|---|---|
| E1 | Celo mainnet chain ID is 42220 | `cast chain-id` against forno.celo.org | 2026-12-11 |
| E2 | Celo Sepolia chain ID is 11142220 | `cast chain-id` against forno.celo-sepolia.celo-testnet.org | 2026-12-11 |
| E3 | ERC-8004 IdentityRegistry mainnet `0x8004A169FB4a3325136EB29fA0ceB6D2e539a432`, code deployed, `getVersion()` = "2.0.0", `name()` = "AgentIdentity" | onchain read + erc-8004-contracts README | 2026-12-11 |
| E4 | ERC-8004 ReputationRegistry mainnet `0x8004BAa17C55a88189AE136b182e5fdA19dE9b63`, `getVersion()` = "2.0.0", `getIdentityRegistry()` = E3 | onchain read + README | 2026-12-11 |
| E5 | ERC-8004 Sepolia Identity `0x8004A818BFB912233c491871b3d84c89A494BD9e`, Reputation `0x8004B663056A597Dffe9eCcC1965A193B7388713`, both "2.0.0" | onchain read + README | 2026-12-11 |
| E6 | USDC mainnet `0xcebA9300f2b948710d2653dD7B07f33A8B32118C`, symbol USDC, 6 decimals | onchain read | 2026-12-11 |
| E7 | USDT mainnet `0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e`, symbol USD₮, 6 decimals | onchain read | 2026-12-11 |
| E8 | ERC-8183 reference pinned at `142e669c1fd318486a4628395b629f033654dd06` (2026-06-30, "Merge PR #24 okx/feature/meta-transactions-and-claims"); 76/76 upstream tests pass with forge 1.10.1 | local `forge test` | 2026-12-11 |
| E9 | ERC-8183 `createJob` and `setProvider` are **not hooked**; `setBudget`, `fund`, `submit`, `complete`, `reject` and the claim functions are; `claimRefund` is not | `docs/02-hook-system.md` + `ERC8183.sol` @E8 | 2026-12-11 |
| E10 | Core enforces client≠provider and evaluator≠provider, but **not** client≠evaluator | `ERC8183.sol` `_createJob`, `_setProvider` @E8 | 2026-12-11 |
| E11 | The core stores `providerAgentId` in the Job struct. It is set at `createJob` and can only change via `setProvider` while provider == 0 | `ERC8183.sol` @E8 | 2026-12-11 |
| E12 | `giveFeedback(uint256,int128,uint8,string,string,string,string,bytes32)` reverts if `isAuthorizedOrOwner(msg.sender, agentId)` ("Self-feedback not allowed") or if the agent doesn't exist | `ReputationRegistryUpgradeable.sol` @ erc-8004-contracts `b9e466c` | 2026-12-11 |
| E13 | `getSummary(agentId, address[] clients, tag1, tag2)` reverts on an empty client list; returns `(uint64 count, int128 summaryValue, uint8 decimals)` | same | 2026-12-11 |
| E14 | Identity `getAgentWallet(agentId)` reads metadata "agentWallet"; the wallet is cleared on NFT transfer | `IdentityRegistryUpgradeable.sol` @ b9e466c | 2026-12-11 |
| E15 | Self Agent ID registry is listed as mainnet `0xaC3DF9ABf80d0F5c020C06B04Cced27763355944`, Sepolia `0x043DaCac8b0771DD5b444bCC88f2f8BBDBEdd379` | selfxyz/self-agent-id README @ `602d2da` | 2026-12-11 (verified onchain: code present, `name()`="Self Agent ID") |
| E16 | Hook-written feedback is accepted by the **real** Celo mainnet ERC-8004 Reputation Registry (contract `msg.sender` is OK); `complete()` incl. hook + feedback write ≈ 347k gas | `forge test --match-path test/fork/* --fork-url https://forno.celo.org` | 2026-12-11 |
| E17 | Self registry `maxAgentsPerHuman()` = 10 on mainnet, 0 (unlimited) on Sepolia | onchain read | 2026-12-11 |
| E18 | anvil's well-known test accounts carry EIP-7702 delegation code on Celo Sepolia (`0xef0100…`), and ERC-8004 `register` (ERC-721 safeMint) reverts for them. Smart accounts without `onERC721Received` cannot register agents | `cast code`, local e2e | 2026-12-11 |
| E19 | Full e2e (register agent → create → budget → fund → submit → signed verdict relayed → settle → feedback → verify; reject; expiry; STRICT guard) passes on an anvil fork of Celo Sepolia with the real registries in 57s | `scripts/e2e-local.sh` | 2026-12-11 |
| E20 | Mento SortedOracles on Celo mainnet resolves through the Celo Registry `0x000000000000000000000000000000000000ce10` → `0xefB84935239dAcdecF7c5bA76d8dE40b077B7b33`. `medianRate(token)` returns (numerator, denominator 1e24), in units of the stable per 1 CELO: USDm `0x765DE816845861e75A25fCA122bb6898B8B1282a` 0.0484, EURm `0xD8763CBa276a3738E6DE85b4b3bF5FDed6D6cA73` 0.0450, BRLm `0xe8537a3d056DA446677B9E9d6c5dB704EaAb4787` 0.2799. Addresses match Celopedia `contracts.md` | `cast call` on Forno; Celopedia @ ec411cea | 2026-12-11 |
| E21 | Mento `medianTimestamp` for USDm/EURm/BRLm was 1796947209, about 22h before the read (1797026610). Medians update rarely, so the validator's age bound is 3 days (D-011) | `cast call` | 2026-12-11 |
| E22 | Attribution tags: ERC-8021, `@celo/attribution-tags` (MIT, 0.7.0) `toDataSuffix(code)`, code `[a-z0-9_]` 1–32 chars, appended to calldata. Facilitator-side tagging of x402 settlements is not live yet | docs.celo.org/build/agents/attribution-tags; npm | 2026-12-11 |
| E23 | x402 on Celo: v2 packages `@x402/express`, `@x402/core`, `@x402/evm`, `@x402/fetch` 2.34.0 (Apache-2.0). Facilitator `https://api.x402.celo.org` (mainnet) and `https://api.x402.sepolia.celo.org` (Sepolia). `/settle` needs `X-API-Key`. Use an explicit price object; the `"$0.01"` shorthand throws on Celo | docs.celo.org/build/agents/x402 (celo-org/docs checkout) | 2026-12-11 |
| E24 | Celo Sepolia USDC `0x01C5C0122039549AD1493B8220cABEdD739BC44E`: name "USDC", version "2", 6 decimals. Sepolia facilitator `/supported` lists it as the only asset (exact + upto, EIP-3009). Mainnet facilitator lists USDC `0xcebA…118C` | `cast call`; `curl /supported` | 2026-12-11 |
| E25 | Our x402 gate returns HTTP 402 from the real Sepolia facilitator with `PAYMENT-REQUIRED` (base64 JSON): network `eip155:11142220`, amount 1000, asset Sepolia USDC, payTo = provider | `scripts/agents-demo.ts` | 2026-12-11 |
| E26 | Reference agents end to end on an anvil fork of Celo Sepolia, as three separate processes and in the demo: the honest job Completed with feedback; the faulty provider (rate skewed 5%) was REJECTED by the validator (`mismatch:EURm`); receipts verify; `createJob` calldata decodes to attribution code `agentescrow` | `scripts/agents-demo.ts`, `agents/*/src/main.ts` | 2026-12-11 |
| E27 | Celopedia skill installed (celo-org/celopedia-skills @ ec411cea, Apache-2.0) at `.claude/skills/celopedia-skill`, local only (gitignored). Its network-info.md confirms USDC fee-currency adapter `0x2F25deB3848C207fc8E0c34035B3Ba7fC157602B` and FeeCurrencyDirectory `0x15F344b9E6c3Cb6F0376A36A64928b13F62C6276` | Option B install from its README | 2026-12-11 |
| E28 | Celo docs: verify Foundry deployments with `forge verify-contract --chain-id 42220 <addr> <path> --etherscan-api-key $ETHERSCAN_API_KEY --watch` (also 11142220). Blockscout verification is referred to docs.blockscout.com. Safe Wallet (app.safe.global) is listed in Celo's wallet tools | celo-org/docs `build/tools/contract-verification/index.mdx`, `build/tools/wallets/index.mdx` | 2026-12-11 |
| E29 | Safe batch → admin preflight works end to end on an anvil fork of Celo Sepolia (ADMIN ≠ deployer): 5 checks fail before the batch, `PREFLIGHT OK` after the 4 batched calls | `scripts/safe-batch.ts`, `scripts/check-admin.ts` | 2026-12-11 |
| E30 | Evidence jobs on an anvil fork of Celo Sepolia: J1 completed with a third-party relay; J2 completed, priced per rate (0.25); J3 staged rejection; J4 staged expiry counted as a provider failure; S1 STRICT fund mined as reverted | `scripts/evidence-jobs.ts --local --strict-revert` | 2026-12-11 |
| E31 | Celo mainnet ERC-8004 feedback snapshot (to 2026-12-12 00:09 UTC): 30,186 entries, 7,807 agents, 4,340 raters, top-10 raters 75.0%, 0 escrow-backed. Completeness spot check: collected count == registry `getLastIndex(agentId, client)` for 6 of 6 pairs (agents 9308, 187, 9895, 625, 5985, 9339) | `apps/explorer/src/collect.ts`; `cast call getLastIndex` on Forno | 2026-12-12 |
| E32 | **Live Celo Sepolia deployment** (block 43752054): core proxy `0xDDca8B78a4D58ACD713dc7fd104Df12dcaF0F371` (impl `0xDB3D2403640aBe9D109AAf86A764A9BFcAf4B633`), STRICT hook `0x74A63E8Ba500c5e7a51424ec2264665Ca1ed0FD8`, OPEN hook `0x078ae1AE7c5f8819014D008fd50B60dcec9A29bb`, evaluator `0xb852cE5269e6fCFd824C617669E15b5E4199DcE8`, mock token `0xA75e65be871A7001145Cc85E7f4E2b31e6Cd5342`. `check-admin.ts` → `PREFLIGHT OK`. Deploy used ~0.57 CELO at 55 gwei | `forge script … --broadcast`; `contracts/deployments/11142220.json` | 2026-12-12 |
| E33 | Live Sepolia e2e passed in 390s (jobs 8–10 + STRICT guard; registry count matches scored jobs 2 vs 2). Evidence jobs passed: J1 #12, J2 #13, J3 #14 (staged), J4 #11 (staged), S1 #15; agents 1502–1504. `agentescrow verify` → PASS for 12, 13, 14, 11 | `scripts/deploy-sepolia.sh`; `docs/evidence-runs/11142220-2026-12-12T113000.json` | 2026-12-12 |
| E34 | Forno (load-balanced) can serve a read from a node one block behind: right after a mined tx, a simulation reverted `InvalidJob()` for an existing job, and a `getJob` returned a zero budget after `setBudget` was mined. Fixed in the SDK (D-014). Not visible on a single-node anvil fork | live Sepolia runs | 2026-12-12 |
| E35 | Admin Safe on Celo mainnet `0x2069f507fB47A2a7c3B8d91c5b1860913DcC6442`: `getOwners()` = [`0x08A2262c1013Ad0AC60CB14c732C7BC254e2f574`, `0x2eAC86dc25204f110e84f4729759E7Bb142961CF`], `getThreshold()` = 2, `VERSION()` = "1.5.0", no modules, no guard, nonce 0 | `cast call` on Forno | 2026-12-14 |

## Mainnet transactions
(none yet)

## Integrators
(none yet)
