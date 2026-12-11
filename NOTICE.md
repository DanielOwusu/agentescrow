# NOTICE

AgentEscrow is MIT licensed. It depends on, but does not modify:

- ERC-8183 reference implementation, https://github.com/erc-8183/base-contracts (MIT), vendored as a git submodule at commit `142e669c1fd318486a4628395b629f033654dd06` in `contracts/vendor/erc-8183-base-contracts`. Zero diff.
- OpenZeppelin Contracts and Contracts Upgradeable v5.6.1 (MIT), via the vendored ERC-8183 submodule.
- forge-std (MIT/Apache-2.0).

Minimal call interfaces (function signatures only) are declared in `contracts/src/interfaces/` so our contracts can call these deployed registries. No implementation code was copied from either project:

- ERC-8004 registries, https://github.com/erc-8004/erc-8004-contracts (source files carry SPDX MIT).
- Self Agent ID registry, https://github.com/selfxyz/self-agent-id. **That repository is licensed under the Business Source License 1.1.** We use only the public ABI of the deployed contract.

Runtime npm dependencies of the reference agents (not copied, installed from npm):

- `@x402/express`, `@x402/core`, `@x402/evm`, `@x402/fetch` 2.34.0 (Apache-2.0), https://github.com/coinbase/x402
- `@celo/attribution-tags` 0.7.0 (MIT)
- `express` 4 (MIT)

The Celopedia skill (celo-org/celopedia-skills, Apache-2.0) is used locally as a coding reference and is not part of this repository.
