import type { IncomingMessage, ServerResponse } from "node:http";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

export type ServerFactory = () => McpServer;
export type FileDownload = (request: IncomingMessage, response: ServerResponse) => Promise<void>;

type ServerConfiguration = {
  makeServer: (local: boolean) => McpServer;
  download?: FileDownload;
};

export type ConfigureServer = (
  httpToken?: string,
) => ServerConfiguration | Promise<ServerConfiguration>;
