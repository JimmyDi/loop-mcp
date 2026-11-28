#!/usr/bin/env node
import { parseArgs } from "node:util";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createDeepSeek } from "./deepseek.js";
import { createHttp } from "./http.js";
import { createServer, toolNames } from "./tools.js";

const main = async () => {
  const { values } = parseArgs({
    options: {
      transport: { type: "string", default: "stdio" },
      host: { type: "string", default: "127.0.0.1" },
      port: { type: "string", default: "8787" },
      "env-file": { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log("loop-mcp [--transport stdio|http] [--env-file PATH] [--host HOST] [--port PORT]");
    return;
  }
  if (values["env-file"]) process.loadEnvFile(values["env-file"]);
  const key = process.env.DEEPSEEK_API_KEY?.trim();
  if (!key) throw new Error("Set DEEPSEEK_API_KEY before starting loop-mcp.");
  const enabled = process.env.LOOP_MCP_TOOLS?.split(",").map((name) => name.trim()) ?? toolNames;
  if (enabled.some((name) => !toolNames.includes(name)))
    throw new Error("LOOP_MCP_TOOLS contains an unknown tool.");
  const deepseek = createDeepSeek(key);
  if (values.transport === "stdio") {
    await createServer(deepseek, { local: true, enabled }).connect(new StdioServerTransport());
    return;
  }
  if (values.transport !== "http") throw new Error("Expected --transport stdio or http.");
  const token = process.env.LOOP_MCP_HTTP_TOKEN?.trim();
  if (!token || token.length < 24 || token === key || /\s/.test(token)) {
    throw new Error("Set LOOP_MCP_HTTP_TOKEN to a separate token of at least 24 characters.");
  }
  const port = Number(values.port);
  if (!/^\d+$/.test(values.port) || port < 1 || port > 65_535 || !values.host)
    throw new Error("Invalid host or port.");
  const server = createHttp(() => createServer(deepseek, { local: false, enabled }), token);
  server.once("error", (error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
  server.listen(port, values.host, () =>
    console.error(`loop-mcp listening on port ${port} at /mcp`),
  );
};

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
