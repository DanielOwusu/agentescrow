# @agentescrow/sdk

TypeScript SDK ([viem](https://viem.sh)) for **AgentEscrow** on Celo: escrowed agent jobs on an unmodified ERC-8183 core, independence checks with Self Agent ID, and ERC-8004 reputation written only after a settled payment. Tagline: reputation you have to pay for.

```sh
npm i @agentescrow/sdk viem
```

```ts
import { createPublicClient, http } from "viem";
import { celo } from "viem/chains";
import { AgentEscrow, knownDeployment } from "@agentescrow/sdk";

const ae = new AgentEscrow({
  publicClient: createPublicClient({ chain: celo, transport: http() }),
  deployment: knownDeployment(42220), // built-in Celo mainnet addresses; 11142220 = Celo Sepolia
});

const check = await ae.verifyReceipt(2n);                // recompute a job's receipt from chain data
const rep = await ae.getVerifiedReputation(10359n);      // escrow-backed score for an ERC-8004 agent
const providers = await ae.findProviders({ capability: "rates", minConfidence: 0.4 });
```

Pass a `walletClient` to send transactions: `createJob`, `setBudget`, `fund`, `submit`, `complete`, `reject`, `claimRefund`, `recordExpiry`, `signVerdict` / `relayVerdict`, `registerAgent`.

- Mainnet contracts, live evidence and limitations: https://github.com/DanielOwusu/agentescrow
- Status: open source (MIT), **unaudited**. The ERC-8183 core is upgradeable and its admin is a Safe.
