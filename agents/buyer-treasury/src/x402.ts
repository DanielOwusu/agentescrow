/**
 * x402 buyer side (Celo docs, build/agents/x402, read 2026-12-11): wrap fetch so a 402 from the provider's
 * /quote is paid with a signed EIP-3009 USDC authorization. Spend controls cap each payment explicitly.
 */
import { wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { registerExactEvmScheme } from "@x402/evm/exact/client";
import { toClientEvmSigner } from "@x402/evm";
import type { LocalAccount, PublicClient } from "viem";

export const X402_USDC = {
  42220: "0xcebA9300f2b948710d2653dD7B07f33A8B32118C",
  11142220: "0x01C5C0122039549AD1493B8220cABEdD739BC44E",
} as const;

/** maxPerPayment is in USDC base units (6 decimals); default 10000 = $0.01. */
export function x402Fetch(o: { account: LocalAccount; publicClient: PublicClient; chainId: 42220 | 11142220; maxPerPayment?: string }): typeof fetch {
  const client = new x402Client();
  registerExactEvmScheme(client, {
    signer: toClientEvmSigner(o.account, o.publicClient as never),
    networks: [`eip155:${o.chainId}`],
  });
  client.setSpendControls({
    maxAmountPerPayment: false,
    allowedAssets: [{ network: `eip155:${o.chainId}`, asset: X402_USDC[o.chainId], maxAmountPerPayment: o.maxPerPayment ?? "10000" }],
  });
  return wrapFetchWithPayment(fetch, client) as typeof fetch;
}
