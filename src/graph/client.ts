import { z } from "zod";

import { createGraphMutations } from "./mutations.ts";
import type { AuthorizeGraph, GraphScope } from "./request.ts";
import { createGraphRequest, encodeId, GraphRequestError } from "./request.ts";

const collection = <T extends z.ZodType>(item: T) =>
  z.object({ value: z.array(item), "@odata.nextLink": z.string().optional() });

const mailSummary = z.object({ subject: z.string().nullable(), receivedDateTime: z.string() });
const mailReference = mailSummary.extend({ id: z.string() });
const mailBody = mailSummary.extend({
  body: z.object({ contentType: z.literal("text"), content: z.string() }),
});
const eventTime = z.object({ dateTime: z.string(), timeZone: z.string() });
const calendarEvent = z.object({
  id: z.string(),
  subject: z.string().nullable(),
  start: eventTime,
  end: eventTime,
  isAllDay: z.boolean(),
});
const driveItem = z.object({
  id: z.string(),
  name: z.string(),
  size: z.number().nullish(),
  folder: z.object({}).nullish(),
});
const maxBodyLength = 12_000;

export const createGraphClient = (authorize: AuthorizeGraph, request: typeof fetch = fetch) => {
  const send = createGraphRequest(authorize, request);
  const get = (
    scope: GraphScope,
    path: string,
    params: Record<string, string>,
    signal: AbortSignal,
    prefer?: string,
  ) => send(scope, path, signal, { params, headers: prefer ? { Prefer: prefer } : undefined });

  return {
    ...createGraphMutations(send),
    listRecentMail: async (limit: number, includeIds: boolean, signal: AbortSignal) => {
      const item = includeIds ? mailReference : mailSummary;
      const response = await get(
        "Mail.ReadWrite",
        "me/messages",
        {
          $top: String(limit),
          $select: includeIds ? "id,subject,receivedDateTime" : "subject,receivedDateTime",
          $orderby: "receivedDateTime desc",
        },
        signal,
      );
      return { messages: collection(item).parse(response).value.slice(0, limit) };
    },
    getMailBody: async (messageId: string, signal: AbortSignal) => {
      const { body, ...summary } = mailBody.parse(
        await get(
          "Mail.ReadWrite",
          `me/messages/${encodeId(messageId)}`,
          { $select: "subject,receivedDateTime,body" },
          signal,
          'outlook.body-content-type="text"',
        ),
      );
      return {
        ...summary,
        body: body.content.slice(0, maxBodyLength).toWellFormed(),
        truncated: body.content.length > maxBodyLength,
      };
    },
    listCalendarEvents: async (start: string, end: string, limit: number, signal: AbortSignal) => {
      const { value, "@odata.nextLink": next } = collection(calendarEvent).parse(
        await get(
          "Calendars.ReadWrite",
          "me/calendarView",
          {
            startDateTime: new Date(start).toISOString(),
            endDateTime: new Date(end).toISOString(),
            $top: String(limit),
            $select: "id,subject,start,end,isAllDay",
          },
          signal,
        ),
      );
      return { events: value.slice(0, limit), hasMore: Boolean(next) || value.length > limit };
    },
    listDriveItems: async (folderId: string | undefined, limit: number, signal: AbortSignal) => {
      const path = folderId ? `me/drive/items/${encodeId(folderId)}` : "me/drive/root";
      const list = () =>
        get(
          "Files.ReadWrite",
          `${path}/children`,
          { $top: String(limit), $select: "id,name,size,folder" },
          signal,
        );
      const response = await list().catch(async (error: unknown) => {
        if (folderId || !(error instanceof GraphRequestError) || error.status !== 404) throw error;
        // Graph can provision an eligible account's default drive on this endpoint.
        await get("Files.ReadWrite", "me/drive", { $select: "id" }, signal);
        return list();
      });
      const { value, "@odata.nextLink": next } = collection(driveItem).parse(response);
      const items = value.slice(0, limit).map(({ folder, ...item }) => ({
        ...item,
        type: folder ? "folder" : "file",
      }));
      return { items, hasMore: Boolean(next) || value.length > limit };
    },
  };
};

export type GraphClient = ReturnType<typeof createGraphClient>;
