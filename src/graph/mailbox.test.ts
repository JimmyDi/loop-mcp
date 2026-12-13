import assert from "node:assert/strict";
import { test } from "node:test";
import { createGraphClient } from "./client.ts";

const signal = new AbortController().signal;

test("mail search, move and read status run under Mail.ReadWrite, sends under Mail.Send", async () => {
  const scopes: string[] = [];
  const paths: string[] = [];
  const bodies: unknown[] = [];
  const graph = createGraphClient(
    async (scope) => {
      scopes.push(scope);
      return "synthetic-token";
    },
    async (input, options) => {
      const url = new URL(String(input));
      paths.push(url.pathname);
      if (options?.body) bodies.push(JSON.parse(String(options.body)));
      if (url.pathname.endsWith("/reply") || url.pathname.endsWith("/forward"))
        return new Response(null, { status: 202 });
      if (url.pathname.endsWith("/move")) return Response.json({ id: "new-id" });
      if (options?.method === "PATCH") return Response.json({ id: "new-id", isRead: false });
      assert.equal(url.searchParams.get("$search"), '"subject:example"');
      return Response.json({ value: [{ id: "message" }] });
    },
  );
  await graph.searchMail({ query: "subject:example", limit: 5 }, signal);
  assert.deepEqual(await graph.replyMail("message", "Hello", signal), {
    id: "message",
    status: "accepted",
  });
  await graph.forwardMail("message", undefined, ["recipient@example.invalid"], signal);
  assert.deepEqual(await graph.moveMail("message", "archive", signal), { id: "new-id" });
  assert.deepEqual(await graph.markMailRead("new-id", false, signal), {
    id: "new-id",
    isRead: false,
  });
  assert.deepEqual(scopes, [
    "Mail.ReadWrite",
    "Mail.Send",
    "Mail.Send",
    "Mail.ReadWrite",
    "Mail.ReadWrite",
  ]);
  assert.deepEqual(paths, [
    "/v1.0/me/messages",
    "/v1.0/me/messages/message/reply",
    "/v1.0/me/messages/message/forward",
    "/v1.0/me/messages/message/move",
    "/v1.0/me/messages/new-id",
  ]);
  assert.deepEqual(bodies, [
    { comment: "Hello" },
    { comment: "", toRecipients: [{ emailAddress: { address: "recipient@example.invalid" } }] },
    { destinationId: "archive" },
    { isRead: false },
  ]);
});
