#!/usr/bin/env node
import { parseArgs } from "node:util";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createMailAuthorization } from "./auth.ts";
import { createListRecentMail } from "./client.ts";
import { createGraphServer } from "./server.ts";

const main = async () => {
  const { values } = parseArgs({ options: { help: { type: "boolean", short: "h" } } });
  if (values.help) {
    console.log("GRAPH_CLIENT_ID=<application-client-id> loop-mcp-graph (STDIO)");
    return;
  }
  const clientId = process.env.GRAPH_CLIENT_ID?.trim();
  if (!clientId || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(clientId)) {
    console.error("Set GRAPH_CLIENT_ID to the Microsoft application (client) ID.");
    process.exitCode = 1;
    return;
  }
  const server = createGraphServer(createListRecentMail(createMailAuthorization(clientId)));
  await server.connect(new StdioServerTransport());
};

main().catch(() => {
  console.error("Unable to start loop-mcp-graph.");
  process.exitCode = 1;
});
