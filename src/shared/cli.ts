import { parseArgs } from "node:util";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createHttp } from "./http.ts";

import type { ConfigureServer } from "./types.ts";

export const startServer = async (command: string, configure: ConfigureServer) => {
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
    console.log(
      `${command} [--transport stdio|http] [--env-file PATH] [--host HOST] [--port PORT]`,
    );
    return;
  }
  if (values["env-file"]) process.loadEnvFile(values["env-file"]);
  if (values.transport === "stdio") {
    const { makeServer } = await configure();
    await makeServer(true).connect(new StdioServerTransport());
    return;
  }
  if (values.transport !== "http") throw new Error("Expected --transport stdio or http.");
  const token = process.env.LOOP_MCP_HTTP_TOKEN?.trim();
  if (!token || token.length < 24 || /\s/.test(token)) {
    throw new Error("Set LOOP_MCP_HTTP_TOKEN to a separate token of at least 24 characters.");
  }
  const port = Number(values.port);
  if (!/^\d+$/.test(values.port) || port < 1 || port > 65_535 || !values.host)
    throw new Error("Invalid host or port.");
  const { makeServer, download } = await configure(token);
  const server = createHttp(() => makeServer(false), token, download);
  server.once("error", (error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
  server.listen(port, values.host, () =>
    console.error("%s listening on port %d at /mcp", command, port),
  );
};
