import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createCalendarClient, registerCalendarTools } from "./calendar.ts";

test("calendar tools register alone and reject reversed list and write ranges", async () => {
  let requests = 0;
  const calendar = createCalendarClient(async () => {
    requests++;
    return { value: [] };
  });
  const server = new McpServer({ name: "calendar-test", version: "1" });
  const client = new Client({ name: "test-client", version: "1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  registerCalendarTools(server, calendar);
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(({ name }) => name).sort(), [
      "create_calendar_event",
      "delete_calendar_event",
      "get_calendar_availability",
      "list_calendar_events",
      "list_calendars",
      "update_calendar_event",
    ]);
    const range = { start: "2027-01-01T11:00Z", end: "2027-01-01T10:00Z" };
    for (const [name, args] of [
      ["list_calendar_events", range],
      ["create_calendar_event", { subject: "Example", time: range }],
      ["update_calendar_event", { event_id: "event", time: range }],
    ] as const) {
      assert.equal((await client.callTool({ name, arguments: args })).isError, true);
    }
    assert.equal(requests, 0);
    assert.equal(
      (
        await client.callTool({
          name: "list_calendar_events",
          arguments: { start: range.end, end: range.start },
        })
      ).isError,
      undefined,
    );
    assert.equal(requests, 1);
  } finally {
    await client.close();
    await server.close();
  }
});

test("alternate calendars, recurrence, reminders and invitations use Graph event fields", async () => {
  const payloads: unknown[] = [];
  const paths: string[] = [];
  const start = "2027-01-04T18:00+08:00";
  const end = "2027-01-04T18:30+08:00";
  const time = { dateTime: "2027-01-04T10:00:00", timeZone: "UTC" };
  const calendar = createCalendarClient(async (scope, path, _, options) => {
    assert.equal(scope, "Calendars.ReadWrite");
    paths.push(path);
    if (options?.method) {
      payloads.push(JSON.parse(options.body ?? "{}"));
      return { id: "event" };
    }
    if (path.endsWith("/calendarView")) {
      return {
        value: [
          { start: time, end: time, showAs: "busy" },
          { start: time, end: time, showAs: "free" },
        ],
      };
    }
    return {
      attendees: [{ emailAddress: { address: "guest@example.invalid" }, type: "optional" }],
    };
  });
  const signal = new AbortController().signal;
  await calendar.createCalendarEvent(
    {
      subject: "Example",
      time: { start, end },
      location: "Room",
      reminder_minutes: 15,
      recurrence: {
        pattern: { frequency: "weekly", days_of_week: ["monday"] },
        interval: 2,
        start_date: "2027-01-04",
        occurrences: 4,
      },
      attendees: ["guest@example.invalid"],
    },
    signal,
    "calendar-id",
  );
  await calendar.updateCalendarEvent(
    "event",
    { recurrence: null, reminder_minutes: null },
    signal,
    ["new@example.invalid"],
  );
  const availability = await calendar.getCalendarAvailability(start, end, 5, signal, "calendar-id");
  assert.deepEqual(availability, {
    busy: [{ start: time, end: time, showAs: "busy" }],
    hasMore: false,
  });
  assert.deepEqual(paths, [
    "me/calendars/calendar-id/events",
    "me/events/event",
    "me/events/event",
    "me/calendars/calendar-id/calendarView",
  ]);
  assert.deepEqual(payloads, [
    {
      subject: "Example",
      start: { dateTime: "2027-01-04T10:00:00.000", timeZone: "UTC" },
      end: { dateTime: "2027-01-04T10:30:00.000", timeZone: "UTC" },
      location: { displayName: "Room" },
      attendees: [{ emailAddress: { address: "guest@example.invalid" }, type: "required" }],
      isReminderOn: true,
      reminderMinutesBeforeStart: 15,
      recurrence: {
        pattern: { type: "weekly", interval: 2, daysOfWeek: ["monday"], firstDayOfWeek: "monday" },
        range: {
          type: "numbered",
          startDate: "2027-01-04",
          numberOfOccurrences: 4,
          recurrenceTimeZone: "UTC",
        },
      },
    },
    {
      attendees: [
        { emailAddress: { address: "guest@example.invalid" }, type: "optional" },
        { emailAddress: { address: "new@example.invalid" }, type: "required" },
      ],
      isReminderOn: false,
      recurrence: null,
    },
  ]);
});
