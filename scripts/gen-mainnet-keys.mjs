// Creates the MAINNET agent wallets for the evidence jobs. Run it yourself, in your own terminal:
//
//   node scripts/gen-mainnet-keys.mjs
//
// Keys are written OUTSIDE the repo to ~/.agentescrow/mainnet.env (file mode 600), and only public addresses are
// printed. Existing keys are never overwritten, so running it again just reprints the addresses.
// Back the file up (e.g. in a password manager). Keep small balances only: these are hot wallets.
// These wallets hold no admin powers; the admin is the Safe.
// Funding hints: live Sepolia spend scaled to a ~200 gwei mainnet gas price (2026-12-12), with margin. Re-check
// `cast gas-price --rpc-url https://forno.celo.org` on the day; unspent CELO stays in the wallets.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

const dir = join(homedir(), ".agentescrow");
const path = join(dir, "mainnet.env");
const roles = [
  ["DEPLOYER_PK", "deploys the contracts; gets no role afterwards", "2.5 CELO"],
  ["AE_BUYER_PK", "hires providers and funds jobs", "0.8 CELO + 2 USDC"],
  ["AE_PROVIDER_PK", "honest rates provider", "0.5 CELO"],
  ["AE_FAULTY_PROVIDER_PK", "STAGED faulty provider (rejection evidence)", "0.25 CELO"],
  ["AE_OFFLINE_PROVIDER_PK", "STAGED offline provider (expiry evidence)", "0.25 CELO"],
  ["AE_VALIDATOR_PK", "signs verdicts (authorised by the Safe)", "0.15 CELO"],
  ["AE_RELAYER_PK", "relays a signed verdict (third-party relay evidence)", "0.2 CELO"],
];

mkdirSync(dir, { recursive: true, mode: 0o700 });
let env = existsSync(path) ? readFileSync(path, "utf8") : "# AgentEscrow MAINNET agent keys. Never commit, paste or share.\n";
console.log(`Keys file: ${path}\n`);
for (const [k, what, fund] of roles) {
  let pk = env.match(new RegExp(`^${k}=(0x[0-9a-fA-F]{64})$`, "m"))?.[1];
  if (!pk) {
    pk = generatePrivateKey();
    env += `${env.endsWith("\n") ? "" : "\n"}${k}=${pk}\n`;
  }
  console.log(`${k.replace(/_PK$/, "").padEnd(19)} ${privateKeyToAccount(pk).address}   fund: ${fund}   (${what})`);
}
writeFileSync(path, env, { mode: 0o600 });
chmodSync(path, 0o600);
console.log(`\nLoad them before running mainnet commands:  set -a; source ${path}; set +a`);
