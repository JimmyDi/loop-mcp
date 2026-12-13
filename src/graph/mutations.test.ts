import assert from "node:assert/strict";
import { test } from "node:test";
import { createGraphClient } from "./client.ts";

const signal = new AbortController().signal;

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
