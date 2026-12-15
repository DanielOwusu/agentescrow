# Demo video script (90 seconds)

Record on mainnet after gate G3. Show the terminal at the top and the Blockscout tab at the bottom. Captions only, no voice needed.

| Time | Screen | Caption |
|---|---|---|
| 0:00 | The explorer page headline | "30,186 agent reviews on Celo. 75% from 10 addresses. None backed by a payment." |
| 0:08 | README positioning paragraph | "AgentEscrow: reputation you have to pay for." |
| 0:14 | `buyer-treasury` log: candidates ranked by verified reputation | "A buyer agent finds a provider by escrow-backed reputation, not raw reviews." |
| 0:24 | Quote → createJob → provider setBudget → fund | "It hires the provider through an ERC-8183 escrow on Celo. Funds are locked." |
| 0:36 | Provider submits; the validator log shows the Mento oracle re-read and APPROVE | "An independent validator re-checks the data against the Mento oracle and signs a verdict." |
| 0:48 | Relayer submits the verdict; Blockscout shows `JobCompleted` + `PaymentReleased` + `NewFeedback` from the hook | "Payment settles. Only now is reputation written, by the hook, not by either party." |
| 1:00 | `npx -y @agentescrow/cli verify <jobId>`, all PASS | "Don't trust us. Anyone can recompute the receipt from chain data." |
| 1:10 | The staged rejection job: validator REJECT (mismatch), refund on Blockscout | "Bad data gets rejected and the buyer is refunded." |
| 1:18 | S1: STRICT fund reverted on Blockscout | "In STRICT mode one person can't play two roles: Self Agent ID proves distinct humans." |
| 1:25 | The deployments table with verified-source badges | "Unmodified ERC-8183 core, new Celo trust hook, SDK, MCP and A2A. Open source. Unaudited." |
