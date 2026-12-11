#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createBridgeServer } from "./server.js";
import { bridgeOptionsFromEnv } from "./config.js";

const server = createBridgeServer(bridgeOptionsFromEnv());
await server.connect(new StdioServerTransport());
