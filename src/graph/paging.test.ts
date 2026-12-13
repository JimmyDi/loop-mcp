import assert from "node:assert/strict";
import { test } from "node:test";
import { createGraphClient } from "./client.ts";

const signal = new AbortController().signal;

test("mail pagination preserves escaped provider cursors without exposing raw URLs", async () => {
  const urls: URL[] = [];
  const route = "/v1.0/me/mailFolders/drafts/messages";
  const nextPath = `${route}?$skiptoken=a%2Bb%3D`;
  const graph = createGraphClient(
    async () => "synthetic-token",
    async (input) => {
      const url = new URL(String(input));
      urls.push(url);
      return urls.length === 1
        ? Response.json({
            value: [{ id: "draft", isDraft: true }],
            "@odata.nextLink": `https://graph.microsoft.com${nextPath}`,
          })
        : Response.json({ value: [] });
    },
  );
  const first = await graph.listMailMessages({ folder_id: "drafts", limit: 1 }, signal);
  assert.equal(urls[0]?.pathname, route);
  assert.equal(first.items[0]?.isDraft, true);
  assert.equal(first.hasMore, true);
  assert.ok(first.nextCursor);
  assert.equal(JSON.stringify(first).includes("skiptoken"), false);
  await assert.rejects(
    graph.listMailFolders({ limit: 1, cursor: first.nextCursor }, signal),
    /unknown or expired/i,
  );
  assert.deepEqual(await graph.listMailMessages({ limit: 1, cursor: first.nextCursor }, signal), {
    items: [],
    hasMore: false,
  });
  assert.equal((urls[1]?.pathname ?? "") + urls[1]?.search, nextPath);
});

test("paging rejects unsafe continuation origins", async () => {
  const graph = createGraphClient(
    async () => "synthetic-token",
    async () =>
      Response.json({
        value: [],
        "@odata.nextLink":
          "https://graph.microsoft.com.example.invalid/v1.0/me/drive/root/children",
      }),
  );
  await assert.rejects(graph.listDriveItems(undefined, 5, signal), /invalid continuation URL/);
});
