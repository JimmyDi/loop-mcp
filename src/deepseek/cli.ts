#!/usr/bin/env node
import { startServer } from "../shared/cli.ts";
import { createDeepSeek } from "./client.ts";
import { createDeepSeekServer, toolNames } from "./server.ts";

startServer("loop-mcp-deepseek", (httpToken) => {
  const key = process.env.DEEPSEEK_API_KEY?.trim();
  if (!key) throw new Error("Set DEEPSEEK_API_KEY before starting loop-mcp-deepseek.");
  if (httpToken === key) {
    throw new Error("Set LOOP_MCP_HTTP_TOKEN to a separate token of at least 24 characters.");
  }
  const enabled = process.env.LOOP_MCP_TOOLS?.split(",").map((name) => name.trim()) ?? toolNames;
  if (enabled.some((name) => !toolNames.includes(name))) {
    throw new Error("LOOP_MCP_TOOLS contains an unknown tool.");
  }
  const deepseek = createDeepSeek(key);
  return { makeServer: (local) => createDeepSeekServer(deepseek, { local, enabled }) };
}).catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
