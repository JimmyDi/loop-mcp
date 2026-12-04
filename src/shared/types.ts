import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

export type ServerFactory = () => McpServer;
export type ConfigureServer = (httpToken?: string) => (local: boolean) => McpServer;
