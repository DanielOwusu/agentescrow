/**
 * Run: AGENTESCROW_DEPLOYMENT=contracts/deployments/11142220.json BUYER_PK=0x… pnpm start
 *
 * Env: RPC_URL, SYMBOLS (default USDm,EURm,BRLm), MAX_BUDGET (default 200000 = 0.20 USDC), MODE (strict|open),
 *      CANDIDATES (comma-separated agent IDs of new providers), MIN_CONFIDENCE, PAY_X402=1 to pay quote fees
 *      (X402_MAX default 10000 = $0.01 per quote).
 */
import type { Address, Hex, LocalAccount } from "viem";
import { agentContext, requireEnv, type RateSymbol } from "@agentescrow/agents-common";
import { hire } from "./buyer.js";
import { x402Fetch } from "./x402.js";

const ctx = agentContext({ deploymentPath: requireEnv("AGENTESCROW_DEPLOYMENT"), rpc: process.env.RPC_URL, privateKey: requireEnv("BUYER_PK") as Hex });
const quoteFetch =
  process.env.PAY_X402 === "1"
    ? x402Fetch({
        account: ctx.ae.walletClient!.account as LocalAccount,
        publicClient: ctx.publicClient,
        chainId: ctx.deployment.chainId as 42220 | 11142220,
        maxPerPayment: process.env.X402_MAX,
      })
    : undefined;

const r = await hire({
  ae: ctx.ae,
  symbols: (process.env.SYMBOLS ?? "USDm,EURm,BRLm").split(",") as RateSymbol[],
  maxBudget: BigInt(process.env.MAX_BUDGET ?? 200_000),
  tokens: Object.values(ctx.deployment.tokens) as Address[],
  mode: (process.env.MODE as "strict" | "open" | undefined) ?? "strict",
  candidates: process.env.CANDIDATES?.split(",").filter(Boolean).map(BigInt),
  minConfidence: process.env.MIN_CONFIDENCE ? Number(process.env.MIN_CONFIDENCE) : undefined,
  quoteFetch,
});
console.log(JSON.stringify(r, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2));
