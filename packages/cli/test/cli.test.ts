import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const entry = fileURLToPath(new URL("../src/index.ts", import.meta.url));

describe("agentescrow CLI", () => {
  it("prints usage and exits 2 without arguments", () => {
    const r = spawnSync("npx", ["tsx", entry], { encoding: "utf8" });
    expect(r.status).toBe(2);
    expect(r.stdout).toContain("agentescrow verify <jobId>");
  });
});
