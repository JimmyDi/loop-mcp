import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { EventChanges } from "./calendar-options.ts";
import { appendAttendees, calendarOptions, eventAttendees, eventBody } from "./calendar-options.ts";
import { createGraphPager, cursorInput } from "./paging.ts";
import type { GraphRequest } from "./request.ts";
import { encodeId, jsonHeaders } from "./request.ts";
import { itemId, listLimit, resultId, subject } from "./schemas.ts";
import { graphReadResult, graphResult, modifies, readOnly } from "./tool-result.ts";

const scope = "Calendars.ReadWrite";
const responseTime = z.object({ dateTime: z.string(), timeZone: z.string() });
const calendarEvent = z.object({
  id: z.string(),
  subject: z.string().nullable(),
  start: responseTime,
  end: responseTime,
  isAllDay: z.boolean(),
  type: z.string().optional(),
  seriesMasterId: z.string().nullish(),
});
const calendarDateTime = z.union([
  z.iso.datetime({ offset: true }),
  z.iso.datetime({ offset: true, precision: -1 }),
]);

const calendarRange = z
  .object({
    calendar_id: itemId.optional(),
    start: calendarDateTime.describe("Inclusive start with a UTC offset or Z."),
    end: calendarDateTime.describe("End after start, with a UTC offset or Z."),
    limit: listLimit,
    cursor: cursorInput,
  })
  .refine(({ start, end }) => Date.parse(start) < Date.parse(end), {
    message: "End must be later than start.",
    path: ["end"],
  });
const eventPath = (id: string) => `me/events/${encodeId(id)}`;
const eventTime = z
  .object({ start: calendarDateTime, end: calendarDateTime })
  .refine(({ start, end }) => Date.parse(start) < Date.parse(end), {
    message: "End must be later than start.",
    path: ["end"],
  });
const eventUpdate = calendarOptions
  .extend({
    event_id: itemId,
    subject: subject.optional(),
    time: eventTime.optional(),
    add_attendees: z.array(z.email()).min(1).max(50).optional(),
  })
  .refine(
    ({ attendees, add_attendees }) => !attendees || !add_attendees,
    "Choose attendees or add_attendees.",
  )
  .refine(
    (input) =>
      Object.entries(input).some(([key, value]) => key !== "event_id" && value !== undefined),
    "Include at least one event change.",
  );

const calendar = resultId.extend({ name: z.string() });
const busyEvent = z.object({
  start: responseTime,
  end: responseTime,
  showAs: z.string().nullish(),
});
const viewPath = (calendarId?: string) =>
  calendarId ? `me/calendars/${encodeId(calendarId)}/calendarView` : "me/calendarView";
const viewParams = (start: string, end: string, limit: number, fields: string) => ({
  startDateTime: new Date(start).toISOString(),
  endDateTime: new Date(end).toISOString(),
  $top: String(limit),
  $select: fields,
});

export const createCalendarClient = (send: GraphRequest) => {
  const page = createGraphPager(send);
  return {
    listCalendars: async (limit: number, signal: AbortSignal, cursor?: string) => {
      const { items, ...pagination } = await page(
        calendar,
        {
          scope,
          kind: "calendars",
          path: "me/calendars",
          params: { $select: "id,name", $top: String(limit) },
          cursor,
        },
        signal,
      );
      return { calendars: items, ...pagination };
    },
    listCalendarEvents: async (
      start: string,
      end: string,
      limit: number,
      signal: AbortSignal,
      calendarId?: string,
      cursor?: string,
    ) => {
      const { items, ...pagination } = await page(
        calendarEvent,
        {
          scope,
          kind: "calendarEvents",
          path: viewPath(calendarId),
          cursor,
          params: viewParams(
            start,
            end,
            limit,
            "id,subject,start,end,isAllDay,type,seriesMasterId",
          ),
        },
        signal,
      );
      return { events: items, ...pagination };
    },
    getCalendarAvailability: async (
      start: string,
      end: string,
      limit: number,
      signal: AbortSignal,
      calendarId?: string,
      cursor?: string,
    ) => {
      const { items, ...pagination } = await page(
        busyEvent,
        {
          scope,
          kind: "calendarAvailability",
          path: viewPath(calendarId),
          cursor,
          params: viewParams(start, end, limit, "start,end,showAs"),
        },
        signal,
      );
      return { busy: items.filter(({ showAs }) => showAs !== "free"), ...pagination };
    },
    createCalendarEvent: async (event: EventChanges, signal: AbortSignal, calendarId?: string) =>
      resultId.parse(
        await send(
          scope,
          calendarId ? `me/calendars/${encodeId(calendarId)}/events` : "me/calendar/events",
          signal,
          {
            method: "POST",
            headers: jsonHeaders,
            body: eventBody(event),
          },
        ),
      ),
    updateCalendarEvent: async (
      id: string,
      event: EventChanges,
      signal: AbortSignal,
      addAttendees?: string[],
    ) => {
      const path = eventPath(id);
      const current =
        addAttendees &&
        eventAttendees.parse(await send(scope, path, signal, { params: { $select: "attendees" } }))
          .attendees;
      const merged = current && addAttendees ? appendAttendees(current, addAttendees) : undefined;
      const body = eventBody(event, merged?.length === current?.length ? undefined : merged);
      if (body === "{}") return { id };
      return resultId.parse(
        await send(scope, path, signal, { method: "PATCH", headers: jsonHeaders, body }),
      );
    },
    deleteCalendarEvent: async (id: string, signal: AbortSignal) => {
      await send(scope, eventPath(id), signal, { method: "DELETE" });
      return { id, deleted: true };
    },
  };
};

export const registerCalendarTools = (
  server: McpServer,
  graph: ReturnType<typeof createCalendarClient>,
) => {
  server.registerTool(
    "list_calendars",
    {
      description: "List the signed-in account’s Outlook calendars and their IDs.",
      inputSchema: { limit: listLimit, cursor: cursorInput },
      annotations: readOnly,
    },
    ({ limit, cursor }, { signal }) =>
      graphReadResult(scope, signal, () => graph.listCalendars(limit, signal, cursor)),
  );
  server.registerTool(
    "get_calendar_availability",
    {
      description:
        "Get busy periods from the signed-in account’s Outlook calendar. When hasMore is true, absence of a busy period does not prove availability.",
      inputSchema: calendarRange,
      annotations: readOnly,
    },
    ({ start, end, limit, calendar_id, cursor }, { signal }) =>
      graphReadResult(scope, signal, () =>
        graph.getCalendarAvailability(start, end, limit, signal, calendar_id, cursor),
      ),
  );
  server.registerTool(
    "list_calendar_events",
    {
      description:
        "List events in an Outlook calendar within an explicit time range. Omit calendar_id for the main calendar. Pass nextCursor with the original range for the next page.",
      inputSchema: calendarRange,
      annotations: readOnly,
    },
    ({ start, end, limit, calendar_id, cursor }, { signal }) =>
      graphReadResult(scope, signal, () =>
        graph.listCalendarEvents(start, end, limit, signal, calendar_id, cursor),
      ),
  );
  server.registerTool(
    "create_calendar_event",
    {
      description:
        "Create an Outlook event on a selected calendar with optional recurrence, location, reminder and attendees. Outlook sends invitations to attendees.",
      inputSchema: calendarOptions.extend({
        subject,
        time: eventTime,
        calendar_id: itemId.optional(),
      }),
      annotations: modifies,
    },
    ({ calendar_id, ...input }, { signal }) =>
      graphResult(scope, signal, () => graph.createCalendarEvent(input, signal, calendar_id)),
  );
  server.registerTool(
    "update_calendar_event",
    {
      description:
        "Update an Outlook event by ID, including recurrence, location, reminder and attendees. Use add_attendees to keep existing attendees or attendees to replace the list. Changing a meeting can notify attendees.",
      inputSchema: eventUpdate,
      annotations: modifies,
    },
    ({ event_id, add_attendees, ...changes }, { signal }) =>
      graphResult(scope, signal, () =>
        graph.updateCalendarEvent(event_id, changes, signal, add_attendees),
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
      graphResult(scope, signal, () => graph.deleteCalendarEvent(event_id, signal)),
  );
};
