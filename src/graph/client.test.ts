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
      assert.equal(
        url.searchParams.get("$select"),
        "id,name,size,folder,file,specialFolder,package,remoteItem",
      );
      return Response.json({
        value: [
          { id: "item", name: "Example", folder: {}, webUrl: "Hidden" },
          { id: "unknown-size", name: "Unknown size", size: null },
          { id: "known-size", name: "Known size", size: 12, file: {} },
          { id: "remote-folder", name: "Remote folder", size: 0, remoteItem: { folder: {} } },
          { id: "remote-file", name: "Remote file", remoteItem: { file: {} } },
          { id: "special", name: "Special folder", specialFolder: {} },
          { id: "package", name: "Notebook", package: {} },
        ],
        "@odata.nextLink":
          "https://graph.microsoft.com/v1.0/me/drive/items/example!folder/children?$skiptoken=page",
      });
    },
  );
  assert.deepEqual(await graph.listCalendarEvents(start, end, 25, signal), {
    events: [{ id: "event", subject: "Example", start: time, end: time, isAllDay: false }],
    hasMore: false,
  });
  const { nextCursor, ...drive } = await graph.listDriveItems("example!folder", 25, signal);
  assert.equal(typeof nextCursor, "string");
  assert.deepEqual(drive, {
    items: [
      { id: "item", name: "Example", type: "folder" },
      { id: "unknown-size", name: "Unknown size", size: null, type: "unknown" },
      { id: "known-size", name: "Known size", size: 12, type: "file" },
      { id: "remote-folder", name: "Remote folder", size: 0, type: "folder" },
      { id: "remote-file", name: "Remote file", type: "file" },
      { id: "special", name: "Special folder", type: "folder" },
      { id: "package", name: "Notebook", type: "package" },
    ],
    hasMore: true,
  });
  assert.deepEqual(scopes, ["Calendars.ReadWrite", "Files.ReadWrite"]);
});

test("an unavailable OneDrive root initializes the default drive and retries once", async () => {
  const calls: string[] = [];
  const graph = createGraphClient(
    async (scope) => {
      assert.equal(scope, "Files.ReadWrite");
      return "synthetic";
    },
    async (input) => {
      const url = new URL(String(input));
      calls.push(url.pathname);
      if (calls.length === 1) return new Response(null, { status: 404 });
      if (calls.length === 2) {
        assert.equal(url.searchParams.get("$select"), "id");
        return Response.json({ id: "synthetic-drive" });
      }
      return Response.json({ value: [{ id: "folder", name: "Example", folder: {} }] });
    },
  );
  assert.deepEqual(await graph.listDriveItems(undefined, 5, signal), {
    items: [{ id: "folder", name: "Example", type: "folder" }],
    hasMore: false,
  });
  assert.deepEqual(calls, [
    "/v1.0/me/drive/root/children",
    "/v1.0/me/drive",
    "/v1.0/me/drive/root/children",
  ]);
});

test("an unavailable drive stops at initialization, and a missing explicit folder never initializes", async () => {
  const calls: string[] = [];
  const graph = createGraphClient(
    async () => "synthetic",
    async (input) => {
      calls.push(new URL(String(input)).pathname);
      return new Response(null, { status: 404 });
    },
  );
  await assert.rejects(graph.listDriveItems(undefined, 5, signal), { status: 404 });
  await assert.rejects(graph.listDriveItems("synthetic-folder", 5, signal), { status: 404 });
  assert.deepEqual(calls, [
    "/v1.0/me/drive/root/children",
    "/v1.0/me/drive",
    "/v1.0/me/drive/items/synthetic-folder/children",
  ]);
});

test("mail, calendar, and drive writes use distinct permissions and explicit write requests", async () => {
  const scopes: string[] = [];
  const calls: {
    method?: string;
    path: string;
    query: string | null;
    body: BodyInit | null | undefined;
  }[] = [];
  const graph = createGraphClient(
    async (scope) => {
      scopes.push(scope);
      return "synthetic";
    },
    async (input, request) => {
      const url = new URL(String(input));
      assert.equal(url.origin, "https://graph.microsoft.com");
      assert.equal(request?.signal, signal);
      calls.push({
        method: request?.method,
        path: url.pathname,
        query: url.searchParams.get("@microsoft.graph.conflictBehavior"),
        body: request?.body,
      });
      if (request?.method === "DELETE") return new Response(null, { status: 204 });
      return Response.json({ id: "test-id", name: "demo.txt", webUrl: "discard-me" });
    },
  );

  assert.deepEqual(await graph.createMailDraft({ subject: "Draft", body: "Text" }, signal), {
    id: "test-id",
  });
  await graph.updateMailDraft("message", { recipients: [] }, signal);
  await graph.deleteMail("message", signal);
  await graph.createCalendarEvent(
    {
      subject: "Example",
      time: { start: "2026-01-01T09:00:00+08:00", end: "2026-01-01T10:00:00+08:00" },
    },
    signal,
  );
  await graph.updateCalendarEvent("event", { subject: "Updated" }, signal);
  await graph.deleteCalendarEvent("event", signal);
  await graph.createDriveFolder("demo", undefined, signal);
  assert.deepEqual(await graph.createDriveTextFile("demo.txt", "Text", "parent", signal), {
    id: "test-id",
    name: "demo.txt",
  });
  await graph.renameDriveItem("file", "new.txt", signal);
  await graph.replaceDriveText("file", "Updated", signal);
  assert.deepEqual(await graph.deleteDriveItem("file", signal), { id: "file", deleted: true });

  assert.deepEqual(scopes, [
    ...Array(3).fill("Mail.ReadWrite"),
    ...Array(3).fill("Calendars.ReadWrite"),
    ...Array(5).fill("Files.ReadWrite"),
  ]);
  assert.deepEqual(
    calls.map(({ method, path }) => [method, path]),
    [
      ["POST", "/v1.0/me/messages"],
      ["PATCH", "/v1.0/me/messages/message"],
      ["DELETE", "/v1.0/me/messages/message"],
      ["POST", "/v1.0/me/calendar/events"],
      ["PATCH", "/v1.0/me/events/event"],
      ["DELETE", "/v1.0/me/events/event"],
      ["POST", "/v1.0/me/drive/root/children"],
      ["PUT", "/v1.0/me/drive/items/parent:/demo.txt:/content"],
      ["PATCH", "/v1.0/me/drive/items/file"],
      ["PUT", "/v1.0/me/drive/items/file/content"],
      ["DELETE", "/v1.0/me/drive/items/file"],
    ],
  );
  assert.deepEqual(JSON.parse(String(calls[1].body)), { toRecipients: [] });
  assert.deepEqual(JSON.parse(String(calls[3].body)).start, {
    dateTime: "2026-01-01T01:00:00.000",
    timeZone: "UTC",
  });
  assert.equal(calls[7].query, "fail");
  assert.equal(calls[7].body, "Text");
});

test("a failed mutation is never replayed", async () => {
  let requests = 0;
  let authorizations = 0;
  const graph = createGraphClient(
    async () => {
      authorizations++;
      return "synthetic";
    },
    async () => {
      requests++;
      return new Response(null, { status: 401 });
    },
  );
  await assert.rejects(graph.createMailDraft({ subject: "Draft" }, signal), { status: 401 });
  assert.equal(requests, 1);
  assert.equal(authorizations, 1);
});
