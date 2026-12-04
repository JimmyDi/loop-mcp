#!/usr/bin/env node
import { startServer } from "../shared/cli.ts";
import { createBackendManager } from "./backend-manager.ts";
import { startBackendProcess } from "./backend-process.ts";
import { createMediaClient } from "./client.ts";
import { createMediaFiles } from "./files.ts";
import { createMediaServer } from "./server.ts";

startServer("loop-mcp-media", async (httpToken) => {
  const endpoint = process.env.LOOP_MCP_MEDIA_URL?.trim();
  const directory = process.env.LOOP_MCP_MEDIA_DIRECTORY?.trim();
  const token = process.env.LOOP_MCP_MEDIA_TOKEN?.trim();
  const mode = process.env.LOOP_MCP_MEDIA_MODE?.trim() || "external";
  if (!directory) throw new Error("Set LOOP_MCP_MEDIA_DIRECTORY before starting Media.");
  if (mode !== "external" && mode !== "managed") {
    throw new Error("LOOP_MCP_MEDIA_MODE must be external or managed.");
  }
  if (mode === "external" && !endpoint)
    throw new Error("Set LOOP_MCP_MEDIA_URL for external mode.");
  if (mode === "managed" && (endpoint || token)) {
    throw new Error(
      "Managed mode sets its own backend URL and token. Remove LOOP_MCP_MEDIA_URL and LOOP_MCP_MEDIA_TOKEN.",
    );
  }
  if (token && token === httpToken) {
    throw new Error("Set different tokens for the media backend and the MCP HTTP client.");
  }
  const manager = endpoint ? undefined : createBackendManager(() => startBackendProcess(directory));
  const backend = endpoint ? createMediaClient(endpoint, token) : manager?.client;
  if (!backend) throw new Error("Could not configure the media backend.");
  const files = await createMediaFiles(directory);
  return {
    makeServer: (local) => createMediaServer(backend, files, local, manager?.track),
    download: files.download,
  };
}).catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
