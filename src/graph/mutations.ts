import { z } from "zod";
import type { GraphRequest } from "./request.ts";
import { encodeId } from "./request.ts";

export type DraftChanges = { subject?: string; body?: string; recipients?: string[] };
export type EventChanges = { subject?: string; time?: { start: string; end: string } };

const resultId = z.object({ id: z.string() });
const itemSummary = resultId.extend({ name: z.string() });
const mailPath = (id: string) => `me/messages/${encodeId(id)}`;
const eventPath = (id: string) => `me/events/${encodeId(id)}`;
const itemPath = (id: string) => `me/drive/items/${encodeId(id)}`;
const folderPath = (id?: string) => (id ? itemPath(id) : "me/drive/root");
const jsonHeaders = { "Content-Type": "application/json" };
const textHeaders = { "Content-Type": "text/plain; charset=utf-8" };

const draftBody = ({ subject, body, recipients }: DraftChanges) =>
  JSON.stringify({
    subject,
    body: body === undefined ? undefined : { contentType: "text", content: body },
    toRecipients: recipients?.map((address) => ({ emailAddress: { address } })),
  });

const toUtc = (value: string) => ({
  dateTime: new Date(value).toISOString().slice(0, -1),
  timeZone: "UTC",
});

const eventBody = ({ subject, time }: EventChanges) =>
  JSON.stringify({
    subject,
    start: time && toUtc(time.start),
    end: time && toUtc(time.end),
  });

export const createGraphMutations = (send: GraphRequest) => ({
  createMailDraft: async (draft: DraftChanges, signal: AbortSignal) =>
    resultId.parse(
      await send("Mail.ReadWrite", "me/messages", signal, {
        method: "POST",
        headers: jsonHeaders,
        body: draftBody(draft),
      }),
    ),
  updateMailDraft: async (id: string, draft: DraftChanges, signal: AbortSignal) =>
    resultId.parse(
      await send("Mail.ReadWrite", mailPath(id), signal, {
        method: "PATCH",
        headers: jsonHeaders,
        body: draftBody(draft),
      }),
    ),
  deleteMail: async (id: string, signal: AbortSignal) => {
    await send("Mail.ReadWrite", mailPath(id), signal, { method: "DELETE" });
    return { id, deleted: true };
  },
  createCalendarEvent: async (event: EventChanges, signal: AbortSignal) =>
    resultId.parse(
      await send("Calendars.ReadWrite", "me/calendar/events", signal, {
        method: "POST",
        headers: jsonHeaders,
        body: eventBody(event),
      }),
    ),
  updateCalendarEvent: async (id: string, event: EventChanges, signal: AbortSignal) =>
    resultId.parse(
      await send("Calendars.ReadWrite", eventPath(id), signal, {
        method: "PATCH",
        headers: jsonHeaders,
        body: eventBody(event),
      }),
    ),
  deleteCalendarEvent: async (id: string, signal: AbortSignal) => {
    await send("Calendars.ReadWrite", eventPath(id), signal, { method: "DELETE" });
    return { id, deleted: true };
  },
  createDriveFolder: async (name: string, folderId: string | undefined, signal: AbortSignal) =>
    itemSummary.parse(
      await send("Files.ReadWrite", `${folderPath(folderId)}/children`, signal, {
        method: "POST",
        headers: jsonHeaders,
        body: JSON.stringify({ name, folder: {}, "@microsoft.graph.conflictBehavior": "fail" }),
      }),
    ),
  createDriveTextFile: async (
    name: string,
    content: string,
    folderId: string | undefined,
    signal: AbortSignal,
  ) =>
    itemSummary.parse(
      await send("Files.ReadWrite", `${folderPath(folderId)}:/${encodeId(name)}:/content`, signal, {
        method: "PUT",
        headers: textHeaders,
        body: content,
        params: { "@microsoft.graph.conflictBehavior": "fail" },
      }),
    ),
  renameDriveItem: async (id: string, name: string, signal: AbortSignal) =>
    itemSummary.parse(
      await send("Files.ReadWrite", itemPath(id), signal, {
        method: "PATCH",
        headers: jsonHeaders,
        body: JSON.stringify({ name }),
      }),
    ),
  replaceDriveText: async (id: string, content: string, signal: AbortSignal) =>
    itemSummary.parse(
      await send("Files.ReadWrite", `${itemPath(id)}/content`, signal, {
        method: "PUT",
        headers: textHeaders,
        body: content,
      }),
    ),
  deleteDriveItem: async (id: string, signal: AbortSignal) => {
    await send("Files.ReadWrite", itemPath(id), signal, { method: "DELETE" });
    return { id, deleted: true };
  },
});
