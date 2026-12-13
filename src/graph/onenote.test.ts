import assert from "node:assert/strict";
import { test } from "node:test";
import { createOneNoteClient } from "./onenote.ts";
import { createGraphRequest } from "./request.ts";

const signal = new AbortController().signal;

test("OneNote browsers follow IDs, read HTML as text, and escape page creation input", async () => {
  const calls: string[] = [];
  const notes = createOneNoteClient(
    createGraphRequest(
      async (scope) => {
        assert.equal(scope, "Notes.ReadWrite");
        return "synthetic";
      },
      async (input, request) => {
        const url = new URL(String(input));
        calls.push(url.pathname);
        assert.equal(request?.signal, signal);
        if (request?.method === "POST") {
          assert.equal(
            new Headers(request.headers).get("Content-Type"),
            "text/html; charset=utf-8",
          );
          assert.ok(String(request.body).includes("<title>&lt;Example&gt;</title>"));
          assert.ok(String(request.body).includes("First &amp; second<br />&lt;script&gt;"));
          assert.doesNotMatch(String(request.body), /<script>/);
          return Response.json({ id: "page", title: "<Example>" }, { status: 201 });
        }
        if (url.pathname.endsWith("/content")) {
          assert.equal(new Headers(request?.headers).get("Accept"), "text/html");
          return new Response(`<p>${"a".repeat(20_001)}</p>`, {
            headers: { "Content-Type": "text/html" },
          });
        }
        if (url.pathname.endsWith("/notebooks"))
          return Response.json({ value: [{ id: "notebook", displayName: "Notebook" }] });
        if (url.pathname.endsWith("/sections"))
          return Response.json({ value: [{ id: "section", displayName: "Section" }] });
        return Response.json({
          value: [{ id: "page", title: "Page", contentUrl: "private test data" }],
        });
      },
    ),
  );
  assert.deepEqual(await notes.listOneNoteNotebooks(5, signal), {
    notebooks: [{ id: "notebook", displayName: "Notebook" }],
    hasMore: false,
  });
  assert.deepEqual(await notes.listOneNoteSections("notebook", 5, signal), {
    sections: [{ id: "section", displayName: "Section" }],
    hasMore: false,
  });
  assert.deepEqual(await notes.listOneNotePages("section", 5, signal), {
    pages: [{ id: "page", title: "Page" }],
    hasMore: false,
  });
  const content = await notes.getOneNotePage("page", signal);
  assert.equal(content.html.length, 20_000);
  assert.equal(content.truncated, true);
  assert.deepEqual(
    await notes.createOneNotePage(
      "section",
      "<Example>",
      ["First & second", "<script>"].join(String.fromCharCode(13, 10)),
      signal,
    ),
    { id: "page", title: "<Example>" },
  );
  assert.deepEqual(calls, [
    "/v1.0/me/onenote/notebooks",
    "/v1.0/me/onenote/notebooks/notebook/sections",
    "/v1.0/me/onenote/sections/section/pages",
    "/v1.0/me/onenote/pages/page/content",
    "/v1.0/me/onenote/sections/section/pages",
  ]);
});
