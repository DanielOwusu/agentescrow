import { describe, expect, it } from "vitest";
import { computeStats } from "../src/stats.js";
import type { RawFeedback } from "../src/model.js";

const HOOK = "0x00000000000000000000000000000000000000aa";
let n = 0;
const fb = (p: Partial<RawFeedback>): RawFeedback => ({
  agentId: "1",
  client: "0x01",
  index: String(n++),
  value: "100",
  decimals: 0,
  tag1: "successRate",
  tag2: "",
  hasUri: false,
  hasHash: false,
  block: 1,
  time: 1000 + n,
  tx: `0x${n}`,
  ...p,
});

describe("computeStats", () => {
  it("splits escrow-backed (hook-written) from raw feedback", () => {
    const { summary, agents } = computeStats(
      [fb({ client: HOOK, hasHash: true }), fb({ client: "0x02" }), fb({ client: "0x02", agentId: "2" })],
      [HOOK.toUpperCase()],
    );
    expect(summary.feedback).toBe(3);
    expect(summary.escrowBacked).toBe(1);
    expect(summary.escrowBackedShare).toBeCloseTo(1 / 3);
    expect(agents.find((a) => a.agentId === "1")!.escrowBacked).toBe(1);
    expect(summary.noEvidence).toBe(2);
  });

  it("flags single-client agents, concentration and spraying clients", () => {
    const list = [
      ...Array.from({ length: 5 }, () => fb({ agentId: "7", client: "0x07" })), // one client only
      ...Array.from({ length: 3 }, (_, i) => fb({ agentId: String(100 + i), client: "0xspray" })),
      fb({ agentId: "8", client: "0x08" }),
      fb({ agentId: "8", client: "0x09" }),
    ];
    const { summary, agents, topClients } = computeStats(list, [], 3);
    const a7 = agents.find((a) => a.agentId === "7")!;
    expect(a7.uniqueClients).toBe(1);
    expect(a7.topClientShare).toBe(1);
    expect(summary.singleClientAgents).toBe(4); // agent 7 and the three sprayed agents
    expect(summary.sprayClients).toBe(1);
    expect(summary.agentsByUniqueClients).toEqual({ "1": 4, "2-4": 1, "5+": 0 });
    expect(topClients[0]).toEqual({ client: "0x07", feedback: 5, agents: 1 });
  });

  it("normalises values by their decimals", () => {
    const { agents } = computeStats([fb({ agentId: "3", value: "9550", decimals: 2 }), fb({ agentId: "3", value: "85", decimals: 0 })]);
    expect(agents[0]!.avgValue).toBeCloseTo((95.5 + 85) / 2);
  });

  it("averages the top tag on its own scale", () => {
    const { agents } = computeStats([
      fb({ agentId: "4", tag1: "uptime", value: "99" }),
      fb({ agentId: "4", tag1: "uptime", value: "97" }),
      fb({ agentId: "4", tag1: "responseTime", value: "1200000" }),
    ]);
    expect(agents[0]!.topTag).toBe("uptime");
    expect(agents[0]!.topTagAvg).toBeCloseTo(98);
  });

  it("empty input is well defined", () => {
    const { summary } = computeStats([]);
    expect(summary.feedback).toBe(0);
    expect(summary.escrowBackedShare).toBe(0);
    expect(summary.firstAt).toBeNull();
  });
});
