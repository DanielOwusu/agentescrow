/**
 * Run: AGENTESCROW_DEPLOYMENT=contracts/deployments/11142220.json VALIDATOR_PK=0x… pnpm start
 *
 * The validator address must be authorised on the SignedVerdictEvaluator (setValidator, by its admin).
 * Env: RPC_URL, DATA_RPC_URL (Mento oracle reads, default mainnet Forno), TOLERANCE_BPS (100), MAX_REPORT_AGE (259200),
 *      RELAY=0 to only sign, POLL_MS (5000).
 */
import { parseAbi, type Hex } from "viem";
import { agentContext, chainRateReader, mainnetDataClient, requireEnv, sleep, DEFAULT_POLICY } from "@agentescrow/agents-common";
import { BasicValidator } from "./validator.js";

const ctx = agentContext({ deploymentPath: requireEnv("AGENTESCROW_DEPLOYMENT"), rpc: process.env.RPC_URL, privateKey: requireEnv("VALIDATOR_PK") as Hex });
const authorised = await ctx.publicClient.readContract({
  address: ctx.deployment.evaluator,
  abi: parseAbi(["function isValidator(address) view returns (bool)"]),
  functionName: "isValidator",
  args: [ctx.address],
});
if (!authorised) throw new Error(`${ctx.address} is not a validator on ${ctx.deployment.evaluator}. Ask the evaluator admin to call setValidator.`);

const v = new BasicValidator({
  ae: ctx.ae,
  reader: chainRateReader(mainnetDataClient()),
  relay: process.env.RELAY !== "0",
  policy: {
    toleranceBps: Number(process.env.TOLERANCE_BPS ?? DEFAULT_POLICY.toleranceBps),
    maxReportAge: Number(process.env.MAX_REPORT_AGE ?? DEFAULT_POLICY.maxReportAge),
  },
});
console.log(`validator-basic ${ctx.address} watching ${ctx.deployment.core}`);
for (;;) {
  await v.tick().catch((e) => console.error(`[validator] tick failed: ${(e as Error).message}`));
  await sleep(Number(process.env.POLL_MS ?? 5000));
}
