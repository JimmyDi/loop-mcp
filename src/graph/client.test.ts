import assert from "node:assert/strict";
import { test } from "node:test";
import { createGraphClient } from "./client.ts";

const signal = new AbortController().signal;

test("refreshes once on 401 and returns only mail summaries", async () => {
  const refreshes: boolean[] = [];
  let requests = 0;
  const list = createGraphClient(
    async (scope, _, refresh) => {
      assert.equal(scope, "Mail.ReadWrite");
      refreshes.push(Boolean(refresh));
      return "example";
    },
    async (input, options) => {
      requests++;
      const url = new URL(String(input));
      assert.equal(url.pathname, "/v1.0/me/messages");
      assert.equal(url.searchParams.get("$select"), "subject,receivedDateTime");
      assert.equal(url.searchParams.get("$top"), "1");
      assert.equal(options?.redirect, "error");
      assert.equal(options?.signal, signal);
      if (requests === 1) return new Response(null, { status: 401 });
      return Response.json({
        value: [{ subject: "Example", receivedDateTime: "2026-01-01T00:00:00Z", body: "Hidden" }],
      });
    },
  ).listRecentMail;
  assert.deepEqual(await list(1, false, signal), {
    messages: [{ subject: "Example", receivedDateTime: "2026-01-01T00:00:00Z" }],
  });
  assert.deepEqual(refreshes, [false, true]);
});

test("a 403 does not trigger a second login or leak Graph error details", async () => {
  let calls = 0;
  const list = createGraphClient(
    async () => {
      calls++;
      return "example";
    },
    async () => new Response("Provider diagnostics", { status: 403 }),
  ).listRecentMail;
  await assert.rejects(list(5, false, signal), (error: Error) => {
    assert.equal(error.message, "Microsoft Graph rejected the request.");
    return true;
  });
  assert.equal(calls, 1);
});

test("requests message IDs only when asked and fetches plain text with Mail.ReadWrite", async () => {
  const scopes: string[] = [];
  const summary = { subject: "Example", receivedDateTime: "2026-01-01T00:00:00Z" };
  const graph = createGraphClient(
    async (scope) => {
      scopes.push(scope);
      return "example";
    },
    async (input, options) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/messages")) {
        assert.equal(url.searchParams.get("$select"), "id,subject,receivedDateTime");
        return Response.json({ value: [{ id: "item+/=", ...summary }] });
      }
      assert.equal(url.pathname, "/v1.0/me/messages/item%2B%2F%3D");
      assert.equal(new Headers(options?.headers).get("Prefer"), 'outlook.body-content-type="text"');
      return Response.json({
        ...summary,
        body: { contentType: "text", content: "a".repeat(12_001) },
      });
    },
  );
  assert.deepEqual(await graph.listRecentMail(5, true, signal), {
    messages: [{ id: "item+/=", ...summary }],
  });
  await assert.rejects(graph.getMailBody("..", signal), /Invalid Microsoft Graph item ID/);
  const message = await graph.getMailBody("item+/=", signal);
  assert.equal(message.body.length, 12_000);
  assert.equal(message.truncated, true);
  assert.deepEqual(scopes, ["Mail.ReadWrite", "Mail.ReadWrite"]);
});

test("uses separate calendar and OneDrive scopes and excludes private links", async () => {
  const scopes: string[] = [];
  const start = "2026-01-01T08:00:00+08:00";
  const end = "2026-01-02T08:00:00+08:00";
  const time = { dateTime: "2026-01-01T01:00:00", timeZone: "UTC" };
  const graph = createGraphClient(
    async (scope) => {
      scopes.push(scope);
      return "example";
    },
    async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/calendarView")) {
        assert.equal(url.searchParams.get("startDateTime"), "2026-01-01T00:00:00.000Z");
        assert.equal(url.searchParams.get("endDateTime"), "2026-01-02T00:00:00.000Z");
        return Response.json({
          value: [
            {
              id: "event",
              subject: "Example",
              start: time,
              end: time,
              isAllDay: false,
              attendees: ["Hidden"],
            },
          ],
        });
      }
      assert.equal(url.pathname, "/v1.0/me/drive/items/example!folder/children");
      return Response.json({
        value: [
          { id: "item", name: "Example", folder: {}, webUrl: "Hidden" },
          { id: "unknown-size", name: "Unknown size", size: null },
          { id: "known-size", name: "Known size", size: 12 },
        ],
        "@odata.nextLink": "Hidden",
      });
    },
  );
  assert.deepEqual(await graph.listCalendarEvents(start, end, 25, signal), {
    events: [{ id: "event", subject: "Example", start: time, end: time, isAllDay: false }],
    hasMore: false,
  });
  assert.deepEqual(await graph.listDriveItems("example!folder", 25, signal), {
    items: [
      { id: "item", name: "Example", type: "folder" },
      { id: "unknown-size", name: "Unknown size", size: null, type: "file" },
      { id: "known-size", name: "Known size", size: 12, type: "file" },
    ],
    hasMore: true,
  });
  assert.deepEqual(scopes, ["Calendars.ReadWrite", "Files.ReadWrite"]);
});
