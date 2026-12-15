# @agentescrow/cli

Check an AgentEscrow job on Celo yourself. "Don't trust us. Check."

```sh
npx @agentescrow/cli verify 2
```

It reads Celo mainnet through a public RPC, recomputes the job's receipt hash from chain data, and checks that it equals the hash the AgentEscrow hook emitted and wrote into ERC-8004 feedback, and that the feedback writer is the hook. Read-only: no keys, no transactions.

```sh
npx @agentescrow/cli verify <jobId> [--chain 42220|11142220] [--rpc <url>] [--json]
npx @agentescrow/cli reputation <agentId> [--mode strict|open|both] [--json]
```

Installed globally (`npm i -g @agentescrow/cli`) the command is just `agentescrow`. Defaults to the built-in Celo mainnet deployment; `--deployment <deployments/<chainId>.json>` points it at another one.

Project, contracts and evidence: https://github.com/DanielOwusu/agentescrow (MIT, unaudited).
