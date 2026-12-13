import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { createGraphPager, cursorInput } from "./paging.ts";
import type { GraphRequest } from "./request.ts";
import { encodeId, GraphRequestError, jsonHeaders } from "./request.ts";
import { itemId, listLimit, resultId } from "./schemas.ts";
import { creates, graphReadResult, graphResult, modifies, readOnly } from "./tool-result.ts";

const scope = "Files.ReadWrite";
const driveFacet = z.object({}).nullish();
export const driveItem = z.object({
  id: z.string(),
  name: z.string(),
  size: z.number().nullish(),
  folder: driveFacet,
  file: driveFacet,
  specialFolder: driveFacet,
  package: driveFacet,
  remoteItem: z.object({ folder: driveFacet, file: driveFacet }).nullish(),
});

export const summarizeDriveItem = ({
  folder,
  file,
  specialFolder,
  package: drivePackage,
  remoteItem,
  ...item
}: z.infer<typeof driveItem>) => {
  if (folder || specialFolder || remoteItem?.folder) return { ...item, type: "folder" };
  if (file || remoteItem?.file) return { ...item, type: "file" };
  if (drivePackage) return { ...item, type: "package" };
  return { ...item, type: "unknown" };
};

export const itemSummary = resultId.extend({ name: z.string() });
export const itemPath = (id: string) => `me/drive/items/${encodeId(id)}`;
export const folderPath = (id?: string) => (id ? itemPath(id) : "me/drive/root");
const textHeaders = { "Content-Type": "text/plain; charset=utf-8" };

export const driveName = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .refine(
    (value) =>
      !/[<>:"/|?*\\]/u.test(value) &&
      !value.endsWith(".") &&
      !Array.from(value).some((character) => character.charCodeAt(0) < 32),
    "Provide one valid file or folder name.",
  );
const fileContent = z.string().max(65_536).describe("Complete UTF-8 text content.");
const folderId = itemId.optional().describe("Parent folder ID. Omit for the OneDrive root.");

export const driveFields = "id,name,size,folder,file,specialFolder,package,remoteItem";

export const createOneDriveClient = (send: GraphRequest) => {
  const page = createGraphPager(send);
  return {
    listDriveItems: async (
      folderId: string | undefined,
      limit: number,
      signal: AbortSignal,
      cursor?: string,
    ) => {
      const list = () =>
        page(
          driveItem,
          {
            scope,
            kind: "driveChildren",
            path: `${folderPath(folderId)}/children`,
            cursor,
            params: { $top: String(limit), $select: driveFields },
          },
          signal,
        );
      const result = await list().catch(async (error: unknown) => {
        if (cursor || folderId || !(error instanceof GraphRequestError) || error.status !== 404)
          throw error;
        // Graph can provision an eligible account's default drive on this endpoint.
        await send(scope, "me/drive", signal, { params: { $select: "id" } });
        return list();
      });
      return { ...result, items: result.items.map(summarizeDriveItem) };
    },
    createDriveFolder: async (name: string, folderId: string | undefined, signal: AbortSignal) =>
      itemSummary.parse(
        await send(scope, `${folderPath(folderId)}/children`, signal, {
          method: "POST",
          headers: jsonHeaders,
          body: JSON.stringify({ name, folder: {}, "@microsoft.graph.conflictBehavior": "fail" }),
        }),
      ),
    createDriveTextFile: async (
      name: string,
      content: string,
      folderId: string | undefined,
      signal: AbortSignal,
    ) =>
      itemSummary.parse(
        await send(scope, `${folderPath(folderId)}:/${encodeId(name)}:/content`, signal, {
          method: "PUT",
          headers: textHeaders,
          body: content,
          params: { "@microsoft.graph.conflictBehavior": "fail" },
        }),
      ),
    renameDriveItem: async (id: string, name: string, signal: AbortSignal) =>
      itemSummary.parse(
        await send(scope, itemPath(id), signal, {
          method: "PATCH",
          headers: jsonHeaders,
          body: JSON.stringify({ name }),
        }),
      ),
    replaceDriveText: async (id: string, content: string, signal: AbortSignal) =>
      itemSummary.parse(
        await send(scope, `${itemPath(id)}/content`, signal, {
          method: "PUT",
          headers: textHeaders,
          body: content,
        }),
      ),
    deleteDriveItem: async (id: string, signal: AbortSignal) => {
      await send(scope, itemPath(id), signal, { method: "DELETE" });
      return { id, deleted: true };
    },
  };
};

export const registerOneDriveTools = (
  server: McpServer,
  graph: ReturnType<typeof createOneDriveClient>,
) => {
  server.registerTool(
    "list_onedrive_files",
    {
      description:
        "List file and folder metadata in the OneDrive root or a folder. Pass nextCursor as cursor for the next page.",
      inputSchema: { folder_id: itemId.optional(), limit: listLimit, cursor: cursorInput },
      annotations: readOnly,
    },
    ({ folder_id, limit, cursor }, { signal }) =>
      graphReadResult(scope, signal, () => graph.listDriveItems(folder_id, limit, signal, cursor)),
  );
  server.registerTool(
    "create_onedrive_folder",
    {
      description:
        "Create a OneDrive folder. An existing item with the same name produces a conflict.",
      inputSchema: { name: driveName, folder_id: folderId },
      annotations: creates,
    },
    ({ name, folder_id }, { signal }) =>
      graphResult(scope, signal, () => graph.createDriveFolder(name, folder_id, signal)),
  );
  server.registerTool(
    "create_onedrive_text_file",
    {
      description:
        "Upload a new UTF-8 text file. An existing item with the same name produces a conflict.",
      inputSchema: { name: driveName, content: fileContent, folder_id: folderId },
      annotations: creates,
    },
    ({ name, content, folder_id }, { signal }) =>
      graphResult(scope, signal, () => graph.createDriveTextFile(name, content, folder_id, signal)),
  );
  server.registerTool(
    "rename_onedrive_item",
    {
      description: "Rename a OneDrive file or folder by exact ID.",
      inputSchema: { item_id: itemId, name: driveName },
      annotations: modifies,
    },
    ({ item_id, name }, { signal }) =>
      graphResult(scope, signal, () => graph.renameDriveItem(item_id, name, signal)),
  );
  server.registerTool(
    "replace_onedrive_text_file",
    {
      description: "Overwrite the entire content of an existing OneDrive text file by exact ID.",
      inputSchema: { item_id: itemId, content: fileContent },
      annotations: modifies,
    },
    ({ item_id, content }, { signal }) =>
      graphResult(scope, signal, () => graph.replaceDriveText(item_id, content, signal)),
  );
  server.registerTool(
    "delete_onedrive_item",
    {
      description:
        "Delete a OneDrive file or folder by exact ID. Deleting a folder affects its contents.",
      inputSchema: { item_id: itemId },
      annotations: modifies,
    },
    ({ item_id }, { signal }) =>
      graphResult(scope, signal, () => graph.deleteDriveItem(item_id, signal)),
  );
};
