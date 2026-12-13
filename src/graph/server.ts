import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { ListRecentMail } from "./client.ts";
import { GraphRequestError } from "./client.ts";

const { version }: { version: string } = JSON.parse(
  readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
);

export const createGraphServer = (listRecentMail: ListRecentMail) => {
  const server = new McpServer({ name: "loop-mcp-graph", version });
  server.registerTool(
    "list_recent_mail",
    {
      description:
        "List recent Outlook mail subjects and received times. First use may open Microsoft sign-in in the browser.",
      inputSchema: { limit: z.number().int().min(1).max(25).default(5) },
      annotations: { readOnlyHint: true },
    },
    async ({ limit }, { signal }) => {
      try {
        const messages = await listRecentMail(limit, signal);
        return { content: [{ type: "text", text: JSON.stringify({ messages }) }] };
      } catch (error) {
        signal.throwIfAborted();
        const message =
          error instanceof GraphRequestError && error.status === 403
            ? "Microsoft Graph denied access. Check the Mail.ReadBasic delegated permission and account access."
            : "Unable to read Outlook mail. Complete Microsoft sign-in in the browser if prompted.";
        return { isError: true, content: [{ type: "text", text: message }] };
      }
    },
  );
  return server;
};
