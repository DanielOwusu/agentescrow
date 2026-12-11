import { describe, expect, it } from "vitest";
import type { AddressInfo } from "node:net";
import type { Address } from "viem";
import type { AgentEscrow } from "@agentescrow/sdk";
import { RatesProvider, createApp } from "../src/provider.js";

const CORE = "0x1111111111111111111111111111111111111111" as Address;
const ME = "0x2222222222222222222222222222222222222222" as Address;
const fakeAe = {
  deployment: { chainId: 11142220, core: CORE, strictHook: CORE, openHook: CORE, evaluator: CORE, deployedAtBlock: 0n },
  walletClient: { account: { address: ME } },
} as unknown as AgentEscrow;
const reader = { blockNumber: async () => 1n, read: async () => ({ numerator: 1n, denominator: 1n, reportedAt: 1n }) };

describe("provider-rates", () => {
  const p = new RatesProvider({ ae: fakeAe, agentId: 9n, reader, price: 150_000n, token: CORE, log: () => {} });

  it("prices per rate when pricePerExtraRate is set", () => {
    const tiered = new RatesProvider({ ae: fakeAe, agentId: 9n, reader, price: 150_000n, pricePerExtraRate: 50_000n, token: CORE, log: () => {} });
    expect(tiered.priceFor(["EURm"])).toBe(150_000n);
    expect(tiered.priceFor(["EURm", "BRLm", "USDm"])).toBe(250_000n);
    const q = tiered.quote("rates:EURm,BRLm");
    expect(q.ok && q.price.amount).toBe("200000");
  });

  it("quotes supported requests and refuses others", () => {
    const q = p.quote("rates:EURm");
    expect(q.ok && q.price.amount).toBe("150000");
    expect(q.ok && q.provider).toBe(ME);
    expect(p.quote("rates:DOGE").ok).toBe(false);
  });

  it("serves only stored deliverables, byte for byte", async () => {
    (p as unknown as { store(j: bigint, b: string): void }).store(3n, '{"a":1}');
    const srv = createApp(p).listen(0);
    const port = (srv.address() as AddressInfo).port;
    try {
      const ok = await fetch(`http://127.0.0.1:${port}/deliverables/${CORE.toLowerCase()}/3.json`);
      expect(ok.status).toBe(200);
      expect(await ok.text()).toBe('{"a":1}');
      expect((await fetch(`http://127.0.0.1:${port}/deliverables/${CORE.toLowerCase()}/4.json`)).status).toBe(404);
      expect((await fetch(`http://127.0.0.1:${port}/deliverables/${CORE.toLowerCase()}/..%2Fx`)).status).toBe(404);
      expect((await fetch(`http://127.0.0.1:${port}/quote?request=rates:BRLm`)).status).toBe(200);
    } finally {
      srv.close();
    }
  });
});
