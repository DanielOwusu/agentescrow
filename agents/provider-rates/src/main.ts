/**
 * Run: AGENTESCROW_DEPLOYMENT=contracts/deployments/11142220.json PROVIDER_PK=0x… PUBLIC_URL=https://… pnpm start
 *
 * Env:
 *   AGENTESCROW_DEPLOYMENT  deployment JSON            RPC_URL       settlement chain RPC (default: Forno)
 *   PROVIDER_PK             provider wallet key        PROVIDER_AGENT_ID  ERC-8004 agent ID; if unset, registers one
 *   PUBLIC_URL              base URL buyers can reach  PORT          default 8787
 *   PRICE                   per job, token base units (default 150000 = 0.15 USDC; jobs below the hook's
 *                          minFeedbackBudget settle but earn no reputation)
 *   PRICE_PER_EXTRA_RATE    added per rate after the first (default 50000 = 0.05 USDC)
 *   PRICE_TOKEN             default: first token in the deployment
 *   QUOTE_X402=1            charge for /quote via x402 (QUOTE_PRICE default 1000 = $0.001; X402_API_KEY for /settle)
 *   DATA_DIR                deliverable storage (default ./data)
 */
import type { Address, Hex } from "viem";
import { buildRegistrationFile, celoTrustHookAbi } from "@agentescrow/sdk";
import { agentContext, chainRateReader, mainnetDataClient, requireEnv, sleep } from "@agentescrow/agents-common";
import { RatesProvider, createApp } from "./provider.js";
import { x402QuoteGate } from "./x402.js";

const ctx = agentContext({ deploymentPath: requireEnv("AGENTESCROW_DEPLOYMENT"), rpc: process.env.RPC_URL, privateKey: requireEnv("PROVIDER_PK") as Hex });
const port = Number(process.env.PORT ?? 8787);
const publicUrl = process.env.PUBLIC_URL ?? `http://127.0.0.1:${port}`;

let agentId = process.env.PROVIDER_AGENT_ID ? BigInt(process.env.PROVIDER_AGENT_ID) : 0n;
if (agentId === 0n) {
  const file = buildRegistrationFile({
    name: "agentescrow-provider-rates",
    description: "Reference AgentEscrow provider: Mento FX rate snapshots (Celo mainnet SortedOracles), sold as escrowed ERC-8183 jobs.",
    chainId: ctx.deployment.chainId,
    identityRegistry: ctx.deployment.identityRegistry,
    x402Support: process.env.QUOTE_X402 === "1",
    agentEscrow: { core: ctx.deployment.core, hook: ctx.deployment.strictHook, capabilities: ["rates"], quoteEndpoint: `${publicUrl}/quote` },
  });
  const r = await ctx.ae.registerAgent(`data:application/json;base64,${Buffer.from(JSON.stringify(file)).toString("base64")}`);
  agentId = r.agentId;
  console.log(`registered ERC-8004 agent ${agentId} (tx ${r.hash}). Set PROVIDER_AGENT_ID=${agentId} next time.`);
}

const token = (process.env.PRICE_TOKEN ?? Object.values(ctx.deployment.tokens)[0]) as Address;
const provider = new RatesProvider({
  ae: ctx.ae,
  agentId,
  reader: chainRateReader(mainnetDataClient()),
  price: BigInt(process.env.PRICE ?? 150_000),
  pricePerExtraRate: BigInt(process.env.PRICE_PER_EXTRA_RATE ?? 50_000),
  token,
  dataDir: process.env.DATA_DIR ?? "./data",
});

const minFeedback = await ctx.publicClient.readContract({ address: ctx.deployment.strictHook, abi: celoTrustHookAbi, functionName: "minFeedbackBudget" });
if (provider.o.price < minFeedback) console.warn(`PRICE ${provider.o.price} is below the hook's minFeedbackBudget ${minFeedback}: jobs will settle but not count for reputation.`);

const gate =
  process.env.QUOTE_X402 === "1"
    ? x402QuoteGate({ chainId: ctx.deployment.chainId as 42220 | 11142220, payTo: ctx.address, amount: process.env.QUOTE_PRICE ?? "1000", apiKey: process.env.X402_API_KEY })
    : undefined;
createApp(provider, gate).listen(port, () => console.log(`provider-rates agent ${agentId} on ${publicUrl} (x402 quote: ${gate ? "on" : "off"})`));

for (;;) {
  await provider.tick().catch((e) => console.error(`[provider] tick failed: ${(e as Error).message}`));
  await sleep(Number(process.env.POLL_MS ?? 5000));
}
