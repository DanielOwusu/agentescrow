/**
 * x402 gate for GET /quote, wired per the Celo docs (docs.celo.org/build/agents/x402, read 2026-12-11):
 * x402 v2 middleware, Celo-hosted facilitator, explicit price object with the asset address and the token's
 * EIP-712 domain in `extra`. `/settle` needs X402_API_KEY (from the x402.celo.org dashboard).
 */
import type { RequestHandler } from "express";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { HTTPFacilitatorClient, type RoutesConfig } from "@x402/core/server";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import type { Address } from "viem";

/** USDC per network, from the Celo x402 docs (Celo Sepolia supports USDC only). */
export const X402_NETWORKS = {
  42220: { facilitator: "https://api.x402.celo.org", usdc: "0xcebA9300f2b948710d2653dD7B07f33A8B32118C" },
  11142220: { facilitator: "https://api.x402.sepolia.celo.org", usdc: "0x01C5C0122039549AD1493B8220cABEdD739BC44E" },
} as const;

export function x402QuoteGate(o: { chainId: 42220 | 11142220; payTo: Address; amount: string; apiKey?: string; facilitatorUrl?: string }): RequestHandler {
  const net = X402_NETWORKS[o.chainId];
  const facilitator = new HTTPFacilitatorClient({
    url: o.facilitatorUrl ?? net.facilitator,
    ...(o.apiKey
      ? {
          createAuthHeaders: async () => {
            const h = { "X-API-Key": o.apiKey! };
            return { verify: h, settle: h, supported: h };
          },
        }
      : {}),
  });
  const server = new x402ResourceServer(facilitator);
  server.register("eip155:*", new ExactEvmScheme());
  const routes: RoutesConfig = {
    "GET /quote": {
      accepts: [
        {
          scheme: "exact",
          network: `eip155:${o.chainId}`,
          payTo: o.payTo,
          price: { amount: o.amount, asset: net.usdc, extra: { name: "USDC", version: "2" } },
        },
      ],
      description: "AgentEscrow provider-rates quote (price and terms for an escrowed Mento rate snapshot job)",
    },
  };
  return paymentMiddleware(routes, server) as unknown as RequestHandler;
}
