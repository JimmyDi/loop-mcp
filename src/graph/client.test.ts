import assert from "node:assert/strict";
import { test } from "node:test";
import { createListRecentMail } from "./client.ts";

const signal = new AbortController().signal;

test("refreshes once on 401 and returns only mail summaries", async () => {
  const refreshes: boolean[] = [];
  let requests = 0;
  const list = createListRecentMail(
    async (_, refresh) => {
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
  );
  assert.deepEqual(await list(1, signal), [
    { subject: "Example", receivedDateTime: "2026-01-01T00:00:00Z" },
  ]);
  assert.deepEqual(refreshes, [false, true]);
});

test("a 403 does not trigger a second login or leak Graph error details", async () => {
  let calls = 0;
  const list = createListRecentMail(
    async () => {
      calls++;
      return "example";
    },
    async () => new Response("Provider diagnostics", { status: 403 }),
  );
  await assert.rejects(list(5, signal), (error: Error) => {
    assert.equal(error.message, "Microsoft Graph rejected the request.");
    return true;
  });
  assert.equal(calls, 1);
});
