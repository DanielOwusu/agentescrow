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

## Mainnet transactions
(none yet)

## Integrators
(none yet)
