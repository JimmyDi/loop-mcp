import assert from "node:assert/strict";
import { test } from "node:test";
import { createOneDriveManagementClient } from "./onedrive-management.ts";

test("OneDrive search escapes OData and move, copy, share and restore use the expected payloads", async () => {
  const calls: unknown[] = [];
  const result = { id: "item", name: "Example" };
  const drive = createOneDriveManagementClient(async (scope, path, _, options) => {
    calls.push([
      scope,
      path,
      options?.method,
      options?.body && JSON.parse(options.body),
      options?.expectedStatus,
    ]);
    if (path.includes("skiptoken")) return { value: [] };
    if (path.startsWith("me/drive/root/search"))
      return {
        value: [{ ...result, file: {} }],
        "@odata.nextLink": "https://graph.microsoft.com/v1.0/me/drive/root/search?$skiptoken=page",
      };
    if (path === "me/drive") return { id: "drive" };
    if (path.endsWith("createLink")) return { link: { webUrl: "https://example.invalid/share" } };
    return result;
  });
  const signal = new AbortController().signal;
  const first = await drive.searchDrive("a'b / c", 5, undefined, signal);
  assert.deepEqual(first.items, [{ ...result, type: "file" }]);
  assert.deepEqual(await drive.searchDrive(undefined, 5, first.nextCursor, signal), {
    items: [],
    hasMore: false,
  });
  await drive.moveDriveItem("item", "folder", signal);
  assert.deepEqual(await drive.copyDriveItem("item", "folder", signal), {
    id: "item",
    accepted: true,
  });
  assert.deepEqual(await drive.shareDriveItem("item", "view", signal), {
    url: "https://example.invalid/share",
  });
  assert.deepEqual(await drive.restoreDriveItem("item", signal), result);
  assert.deepEqual(calls, [
    [
      "Files.ReadWrite",
      "me/drive/root/search(q='a%27%27b%20%2F%20c')",
      undefined,
      undefined,
      undefined,
    ],
    ["Files.ReadWrite", "me/drive/root/search?$skiptoken=page", undefined, undefined, undefined],
    [
      "Files.ReadWrite",
      "me/drive/items/item",
      "PATCH",
      { parentReference: { id: "folder" } },
      undefined,
    ],
    ["Files.ReadWrite", "me/drive", undefined, undefined, undefined],
    [
      "Files.ReadWrite",
      "me/drive/items/item/copy",
      "POST",
      { parentReference: { driveId: "drive", id: "folder" } },
      202,
    ],
    [
      "Files.ReadWrite",
      "me/drive/items/item/createLink",
      "POST",
      { type: "view", scope: "anonymous" },
      undefined,
    ],
    ["Files.ReadWrite.All", "me/drive/items/item/restore", "POST", undefined, undefined],
  ]);
});
