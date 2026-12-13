import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { GraphClient } from "./client.ts";
import { calendarDateTime, graphReadResult, itemId } from "./tool-result.ts";
import { registerGraphWriteTools } from "./write-tools.ts";

const { version }: { version: string } = JSON.parse(
  readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
);

const listLimit = z.number().int().min(1).max(100).default(25);
const calendarRange = z
  .object({
    start: calendarDateTime.describe("Inclusive start with a UTC offset or Z."),
    end: calendarDateTime.describe("End after start, with a UTC offset or Z."),
    limit: listLimit,
  })
  .refine(({ start, end }) => Date.parse(start) < Date.parse(end), {
    message: "End must be later than start.",
    path: ["end"],
  });
const annotations = { readOnlyHint: true };

export const createGraphServer = (graph: GraphClient) => {
  const server = new McpServer({ name: "loop-mcp-graph", version });
  server.registerTool(
    "list_recent_mail",
    {
      description:
        "List recent Outlook mail subjects and received times. Request include_ids when a message needs to be opened with get_mail_body. First use may open Microsoft sign-in.",
      inputSchema: {
        limit: z.number().int().min(1).max(25).default(5),
        include_ids: z.boolean().default(false),
      },
      annotations,
    },
    ({ limit, include_ids }, { signal }) =>
      graphReadResult("Mail.ReadWrite", signal, () =>
        graph.listRecentMail(limit, include_ids, signal),
      ),
  );
  server.registerTool(
    "get_mail_body",
    {
      description:
        "Read an Outlook message as plain text. Use a message ID from list_recent_mail. May require Mail.ReadWrite consent.",
      inputSchema: { message_id: itemId },
      annotations,
    },
    ({ message_id }, { signal }) =>
      graphReadResult("Mail.ReadWrite", signal, () => graph.getMailBody(message_id, signal)),
  );
  server.registerTool(
    "list_calendar_events",
    {
      description:
        "List events on the main Outlook calendar within an explicit time range. May require Calendars.ReadWrite consent.",
      inputSchema: calendarRange,
      annotations,
    },
    ({ start, end, limit }, { signal }) =>
      graphReadResult("Calendars.ReadWrite", signal, () =>
        graph.listCalendarEvents(start, end, limit, signal),
      ),
  );
  server.registerTool(
    "list_onedrive_files",
    {
      description:
        "List file and folder metadata in the OneDrive root or a folder. May require Files.ReadWrite consent.",
      inputSchema: { folder_id: itemId.optional(), limit: listLimit },
      annotations,
    },
    ({ folder_id, limit }, { signal }) =>
      graphReadResult("Files.ReadWrite", signal, () =>
        graph.listDriveItems(folder_id, limit, signal),
      ),
  );
  registerGraphWriteTools(server, graph);
  return server;
};
