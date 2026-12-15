import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { AGENTESCROW_DEPLOYMENTS, knownDeployment } from "../src/index.js";

const fromFile = (id: number) => JSON.parse(readFileSync(new URL(`../../../contracts/deployments/${id}.json`, import.meta.url), "utf8"));

describe("built-in deployments", () => {
  for (const id of [42220, 11142220] as const) {
    it(`chain ${id} matches contracts/deployments/${id}.json`, () => {
      const f = fromFile(id);
      const b = AGENTESCROW_DEPLOYMENTS[id];
      for (const k of ["chainId", "core", "evaluator", "strictHook", "openHook", "deployedAtBlock"] as const) expect(b[k]).toEqual(f[k]);
      expect([...b.tokens]).toEqual(f.tokens);
    });
  }
  it("knownDeployment defaults to Celo mainnet with the verified registries", () => {
    const d = knownDeployment();
    expect(d.chainId).toBe(42220);
    expect(d.reputationRegistry).toBe("0x8004BAa17C55a88189AE136b182e5fdA19dE9b63");
    expect(d.tokens.USDC).toBe("0xcebA9300f2b948710d2653dD7B07f33A8B32118C");
    expect(() => knownDeployment(1)).toThrow(/no built-in/);
  });
});
