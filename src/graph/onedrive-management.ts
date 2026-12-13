import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { driveFields, driveItem, itemPath, itemSummary, summarizeDriveItem } from "./onedrive.ts";
import { createGraphPager, cursorInput } from "./paging.ts";
import type { GraphRequest } from "./request.ts";
import { jsonHeaders } from "./request.ts";
import { itemId, listLimit, resultId, subject } from "./schemas.ts";
import { creates, graphReadResult, graphResult, modifies, readOnly } from "./tool-result.ts";

const scope = "Files.ReadWrite";
const restoreScope = "Files.ReadWrite.All";
const accessType = z.enum(["view", "edit"]);
const shareLink = z.object({ link: z.object({ webUrl: z.url() }) });

export const createOneDriveManagementClient = (send: GraphRequest) => {
  const page = createGraphPager(send);
  return {
    searchDrive: async (
      query: string | undefined,
      limit: number,
      cursor: string | undefined,
      signal: AbortSignal,
    ) => {
      if (!query && !cursor) throw new Error("Provide a search query or page cursor.");
      const literal = encodeURIComponent(query?.replaceAll("'", "''") ?? "").replaceAll("'", "%27");
      const result = await page(
        driveItem,
        {
          scope,
          kind: "driveSearch",
          path: `me/drive/root/search(q='${literal}')`,
          params: { $select: driveFields, $top: String(limit) },
          cursor,
        },
        signal,
      );
      return { ...result, items: result.items.map(summarizeDriveItem) };
    },
    moveDriveItem: async (id: string, folderId: string, signal: AbortSignal) =>
      itemSummary.parse(
        await send(scope, itemPath(id), signal, {
          method: "PATCH",
          headers: jsonHeaders,
          body: JSON.stringify({ parentReference: { id: folderId } }),
        }),
      ),
    copyDriveItem: async (id: string, folderId: string, signal: AbortSignal) => {
      const { id: driveId } = resultId.parse(
        await send(scope, "me/drive", signal, { params: { $select: "id" } }),
      );
      await send(scope, `${itemPath(id)}/copy`, signal, {
        method: "POST",
        expectedStatus: 202,
        headers: jsonHeaders,
        body: JSON.stringify({ parentReference: { driveId, id: folderId } }),
      });
      return { id, accepted: true };
    },
    shareDriveItem: async (id: string, type: z.infer<typeof accessType>, signal: AbortSignal) => {
      const { link } = shareLink.parse(
        await send(scope, `${itemPath(id)}/createLink`, signal, {
          method: "POST",
          headers: jsonHeaders,
          body: JSON.stringify({ type, scope: "anonymous" }),
        }),
      );
      return { url: link.webUrl };
    },
    restoreDriveItem: async (id: string, signal: AbortSignal) =>
      itemSummary.parse(
        await send(restoreScope, `${itemPath(id)}/restore`, signal, { method: "POST" }),
      ),
  };
};

export const registerOneDriveManagementTools = (
  server: McpServer,
  drive: ReturnType<typeof createOneDriveManagementClient>,
) => {
  server.registerTool(
    "search_onedrive_files",
    {
      description:
        "Search the default OneDrive. Provide a query or the nextCursor from a prior search.",
      inputSchema: { query: subject.optional(), limit: listLimit, cursor: cursorInput },
      annotations: readOnly,
    },
    ({ query, limit, cursor }, { signal }) =>
      graphReadResult(scope, signal, () => drive.searchDrive(query, limit, cursor, signal)),
  );
  server.registerTool(
    "move_onedrive_item",
    {
      description: "Move an item to a destination folder ID in the same OneDrive.",
      inputSchema: { item_id: itemId, destination_folder_id: itemId },
      annotations: modifies,
    },
    ({ item_id, destination_folder_id }, { signal }) =>
      graphResult(scope, signal, () => drive.moveDriveItem(item_id, destination_folder_id, signal)),
  );
  server.registerTool(
    "copy_onedrive_item",
    {
      description:
        "Queue a copy to a destination folder ID in the same OneDrive. Check the destination for completion.",
      inputSchema: { item_id: itemId, destination_folder_id: itemId },
      annotations: creates,
    },
    ({ item_id, destination_folder_id }, { signal }) =>
      graphResult(scope, signal, () => drive.copyDriveItem(item_id, destination_folder_id, signal)),
  );
  server.registerTool(
    "share_onedrive_item",
    {
      description:
        "Create an anonymous view or edit sharing link. Anyone holding the link can use the selected access.",
      inputSchema: { item_id: itemId, access: accessType },
      annotations: modifies,
    },
    ({ item_id, access }, { signal }) =>
      graphResult(scope, signal, () => drive.shareDriveItem(item_id, access, signal)),
  );
  server.registerTool(
    "restore_onedrive_item",
    {
      description:
        "Restore a deleted OneDrive Personal item to its original location using its known item ID.",
      inputSchema: { item_id: itemId },
      annotations: modifies,
    },
    ({ item_id }, { signal }) =>
      graphResult(restoreScope, signal, () => drive.restoreDriveItem(item_id, signal)),
  );
};
