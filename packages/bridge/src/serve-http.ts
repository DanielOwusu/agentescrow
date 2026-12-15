#!/usr/bin/env node
/** `agentescrow-bridge`: MCP (Streamable HTTP) at /mcp, A2A at /a2a, agent card at /.well-known/agent-card.json. */
import { startHttp } from "./http.js";
import { bridgeOptionsFromEnv } from "./config.js";

const port = Number(process.env.PORT ?? 8790);
const base = process.env.PUBLIC_URL ?? `http://localhost:${port}`;
await startHttp(bridgeOptionsFromEnv(), port, base, process.env.BRIDGE_TOKEN);
console.log(`AgentEscrow bridge: MCP ${base}/mcp  A2A ${base}/a2a  card ${base}/.well-known/agent-card.json`);
