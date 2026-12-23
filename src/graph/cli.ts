#!/usr/bin/env node
import { parseArgs } from "node:util";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createGraphAuthorization } from "./auth.ts";
import { createGraphCache } from "./auth-cache.ts";
import { createGraphClient } from "./client.ts";
import { createGraphServer } from "./server.ts";

const main = async () => {
  const { values } = parseArgs({
    options: { help: { type: "boolean", short: "h" }, logout: { type: "boolean" } },
  });
  if (values.help) {
    console.log(
      "GRAPH_CLIENT_ID=<application-client-id> loop-mcp-graph [--logout] (STDIO)\n--logout clears the saved Microsoft sign-in for this client ID.",
    );
    return;
  }
  const clientId = process.env.GRAPH_CLIENT_ID?.trim();
  if (!clientId || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(clientId)) {
    console.error("Set GRAPH_CLIENT_ID to the Microsoft application (client) ID.");
    process.exitCode = 1;
    return;
  }
  if (values.logout) {
    try {
      await createGraphCache(clientId).logout();
      console.log("Cleared the local Microsoft sign-in for this client ID.");
    } catch {
      console.error("Unable to clear the local Microsoft sign-in. Check secure storage and retry.");
      process.exitCode = 1;
    }
    return;
  }
  const server = createGraphServer(createGraphClient(createGraphAuthorization(clientId)));
  await server.connect(new StdioServerTransport());
};

main().catch(() => {
  console.error("Unable to start loop-mcp-graph.");
  process.exitCode = 1;
});
