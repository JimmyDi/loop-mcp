import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { GraphClient } from "./client.ts";
import { graphResult, itemId } from "./tool-result.ts";

const creates = { readOnlyHint: false, destructiveHint: false, idempotentHint: false };
const modifies = { readOnlyHint: false, destructiveHint: true, idempotentHint: false };
const mailScope = "Mail.ReadWrite";
const calendarScope = "Calendars.ReadWrite";
const driveScope = "Files.ReadWrite";
const subject = z.string().trim().min(1).max(255);
const draft = z.object({
  subject: subject.optional(),
  body: z.string().max(65_536).optional(),
  recipients: z
    .array(z.email())
    .max(25)
    .optional()
    .describe("To recipients. An empty list clears the recipients on update."),
});
const draftUpdate = draft
  .extend({ message_id: itemId })
  .refine(
    ({ subject, body, recipients }) =>
      subject !== undefined || body !== undefined || recipients !== undefined,
    "Include at least one draft change.",
  );
const dateTime = z.iso.datetime({ offset: true });
const eventTime = z
  .object({ start: dateTime, end: dateTime })
  .refine(({ start, end }) => Date.parse(start) < Date.parse(end), {
    message: "End must be later than start.",
    path: ["end"],
  });
const eventUpdate = z
  .object({ event_id: itemId, subject: subject.optional(), time: eventTime.optional() })
  .refine(
    ({ subject, time }) => subject !== undefined || time !== undefined,
    "Include a subject or a new time range.",
  );
const driveName = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .refine(
    (value) =>
      !/[<>:"/|?*]/u.test(value) &&
      !value.endsWith(".") &&
      !Array.from(value).some((character) => character.charCodeAt(0) < 32),
    "Provide one valid file or folder name.",
  );
const fileContent = z.string().max(65_536).describe("Complete UTF-8 text content.");
const folderId = itemId.optional().describe("Parent folder ID. Omit for the OneDrive root.");

export const registerGraphWriteTools = (server: McpServer, graph: GraphClient) => {
  server.registerTool(
    "create_mail_draft",
    {
      description: "Create an Outlook draft. The message remains a draft.",
      inputSchema: draft.extend({ subject }),
      annotations: creates,
    },
    (input, { signal }) =>
      graphResult(mailScope, signal, () => graph.createMailDraft(input, signal)),
  );
  server.registerTool(
    "update_mail_draft",
    {
      description: "Update the subject, text or recipients of an existing Outlook draft by ID.",
      inputSchema: draftUpdate,
      annotations: modifies,
    },
    ({ message_id, ...changes }, { signal }) =>
      graphResult(mailScope, signal, () => graph.updateMailDraft(message_id, changes, signal)),
  );
  server.registerTool(
    "delete_mail",
    {
      description: "Delete an Outlook message with an exact message ID.",
      inputSchema: { message_id: itemId },
      annotations: modifies,
    },
    ({ message_id }, { signal }) =>
      graphResult(mailScope, signal, () => graph.deleteMail(message_id, signal)),
  );
  server.registerTool(
    "create_calendar_event",
    {
      description:
        "Create an Outlook event on the main calendar. Time inputs need Z or an explicit UTC offset.",
      inputSchema: { subject, time: eventTime },
      annotations: creates,
    },
    (input, { signal }) =>
      graphResult(calendarScope, signal, () => graph.createCalendarEvent(input, signal)),
  );
  server.registerTool(
    "update_calendar_event",
    {
      description:
        "Update an Outlook event's title or time by ID. Changing a meeting can notify attendees.",
      inputSchema: eventUpdate,
      annotations: modifies,
    },
    ({ event_id, ...changes }, { signal }) =>
      graphResult(calendarScope, signal, () =>
        graph.updateCalendarEvent(event_id, changes, signal),
      ),
  );
  server.registerTool(
    "delete_calendar_event",
    {
      description:
        "Delete an Outlook event by ID. Deleting an organized meeting can send cancellations.",
      inputSchema: { event_id: itemId },
      annotations: modifies,
    },
    ({ event_id }, { signal }) =>
      graphResult(calendarScope, signal, () => graph.deleteCalendarEvent(event_id, signal)),
  );
  server.registerTool(
    "create_onedrive_folder",
    {
      description:
        "Create a OneDrive folder. An existing item with the same name produces a conflict.",
      inputSchema: { name: driveName, folder_id: folderId },
      annotations: creates,
    },
    ({ name, folder_id }, { signal }) =>
      graphResult(driveScope, signal, () => graph.createDriveFolder(name, folder_id, signal)),
  );
  server.registerTool(
    "create_onedrive_text_file",
    {
      description:
        "Upload a new UTF-8 text file. An existing item with the same name produces a conflict.",
      inputSchema: { name: driveName, content: fileContent, folder_id: folderId },
      annotations: creates,
    },
    ({ name, content, folder_id }, { signal }) =>
      graphResult(driveScope, signal, () =>
        graph.createDriveTextFile(name, content, folder_id, signal),
      ),
  );
  server.registerTool(
    "rename_onedrive_item",
    {
      description: "Rename a OneDrive file or folder by exact ID.",
      inputSchema: { item_id: itemId, name: driveName },
      annotations: modifies,
    },
    ({ item_id, name }, { signal }) =>
      graphResult(driveScope, signal, () => graph.renameDriveItem(item_id, name, signal)),
  );
  server.registerTool(
    "replace_onedrive_text_file",
    {
      description: "Overwrite the entire content of an existing OneDrive text file by exact ID.",
      inputSchema: { item_id: itemId, content: fileContent },
      annotations: modifies,
    },
    ({ item_id, content }, { signal }) =>
      graphResult(driveScope, signal, () => graph.replaceDriveText(item_id, content, signal)),
  );
  server.registerTool(
    "delete_onedrive_item",
    {
      description:
        "Delete a OneDrive file or folder by exact ID. Deleting a folder affects its contents.",
      inputSchema: { item_id: itemId },
      annotations: modifies,
    },
    ({ item_id }, { signal }) =>
      graphResult(driveScope, signal, () => graph.deleteDriveItem(item_id, signal)),
  );
};
