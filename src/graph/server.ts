import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerCalendarTools } from "./calendar.ts";
import type { GraphClient } from "./client.ts";
import { registerContactsTools } from "./contacts.ts";
import { registerExcelTools } from "./excel.ts";
import { registerMailTools } from "./mail.ts";
import { registerMailAttachmentTools } from "./mail-attachments.ts";
import { registerMailboxTools } from "./mailbox.ts";
import { registerOneDriveTools } from "./onedrive.ts";
import { registerOneDriveManagementTools } from "./onedrive-management.ts";
import { registerOneDriveTransferTools } from "./onedrive-transfer.ts";
import { registerOneNoteTools } from "./onenote.ts";
import { registerTodoTools } from "./todo.ts";

const { version }: { version: string } = JSON.parse(
  readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
);

export const createGraphServer = (graph: GraphClient) => {
  const server = new McpServer({ name: "loop-mcp-graph", version });
  registerMailTools(server, graph);
  registerCalendarTools(server, graph);
  registerOneDriveTools(server, graph);
  registerContactsTools(server, graph);
  registerExcelTools(server, graph);
  registerOneNoteTools(server, graph);
  registerTodoTools(server, graph);
  registerMailAttachmentTools(server, graph);
  registerMailboxTools(server, graph);
  registerOneDriveManagementTools(server, graph);
  registerOneDriveTransferTools(server, graph);
  return server;
};
