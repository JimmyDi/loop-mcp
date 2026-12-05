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
  const external = endpoint ? createMediaClient(endpoint, token) : undefined;
  const manager = createBackendManager(async () =>
    external
      ? { client: external, alive: () => true, stop: async () => {} }
      : startBackendProcess(directory),
  );
  const files = await createMediaFiles(directory, process.env.LOOP_MCP_MEDIA_ARTIFACT_ROOT?.trim());
  const expire = () =>
    files.expire(24 * 60 * 60_000).catch(() => {
      console.error("Could not finish Media scratch cleanup.");
    });
  void expire();
  setInterval(() => void expire(), 60_000).unref();
  return {
    makeServer: (local) => createMediaServer(manager.client, files, local, manager.track),
    download: files.download,
  };
}).catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
