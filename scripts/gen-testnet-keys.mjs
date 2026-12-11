// Generates throwaway TESTNET keys into .env (gitignored). Prints ONLY public addresses. Never use for mainnet.
import { existsSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
// FAULTY_PROVIDER, OFFLINE_PROVIDER and RELAYER are used by scripts/evidence-jobs.ts.
const roles = ["DEPLOYER", "BUYER", "PROVIDER", "VALIDATOR", "FAULTY_PROVIDER", "OFFLINE_PROVIDER", "RELAYER"];
const path = new URL("../.env", import.meta.url);
let env = existsSync(path) ? readFileSync(path, "utf8") : "";
for (const r of roles) {
  const k = `SEPOLIA_${r}_PK`;
  const m = env.match(new RegExp(`^${k}=(0x[0-9a-fA-F]{64})$`, "m"));
  let pk = m?.[1];
  if (!pk) {
    pk = generatePrivateKey();
    env = env.replace(new RegExp(`^${k}=.*\\n?`, "m"), "");
    env += `${env.endsWith("\n") || env === "" ? "" : "\n"}${k}=${pk}\n`;
  }
  console.log(`${r.padEnd(9)} ${privateKeyToAccount(pk).address}`);
}
writeFileSync(path, env);
chmodSync(path, 0o600);
