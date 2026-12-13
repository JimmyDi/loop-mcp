import { randomUUID } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { driveName, itemPath, itemSummary } from "./onedrive.ts";
import type { GraphRequest } from "./request.ts";
import { encodeId, GraphRequestError, jsonHeaders } from "./request.ts";
import { itemId, resultId } from "./schemas.ts";
import { creates, graphReadResult, graphResult, readOnly } from "./tool-result.ts";

const scope = "Files.ReadWrite";
const fragmentUnit = 320 * 1024;
const chunkLimit = 3 * fragmentUnit;
const maxFileBytes = 250_000_000_000;
const storageDomains = ["1drv.com", "onedrive.com", "sharepoint.com", "storage.live.com"];
const startResponse = z.object({
  uploadUrl: z.string(),
  expirationDateTime: z.iso.datetime({ offset: true }),
});
const progress = z.object({
  nextExpectedRanges: z
    .array(z.string().regex(/^[0-9]+-[0-9]*$/))
    .min(1)
    .max(100),
  expirationDateTime: z.iso.datetime({ offset: true }),
});
const offsetInput = z.number().int().min(0).max(maxFileBytes);
const contentInput = z
  .base64()
  .min(1)
  .max(4 * Math.ceil(chunkLimit / 3));

type Upload = { url?: URL; total: number; expires: number; inFlight: boolean; nextOffset: number };

const storageUrl = (value: string) => {
  const url = URL.parse(value);
  if (
    url?.protocol !== "https:" ||
    url.port ||
    url.username ||
    url.password ||
    url.hash ||
    !storageDomains.some((domain) => url.hostname === domain || url.hostname.endsWith(`.${domain}`))
  ) {
    throw new Error("OneDrive supplied an unsupported transfer destination.");
  }
  return url;
};

const readBytes = async (response: Response, limit: number) => {
  const reader = response.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const bytes = Buffer.alloc(limit);
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return bytes.subarray(0, size);
      if (size + value.byteLength > limit)
        throw new Error("OneDrive response exceeded the chunk limit.");
      bytes.set(value, size);
      size += value.byteLength;
    }
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
};

const rangeDetails = async (response: Response, offset: number, limit: number) => {
  if (response.status === 200 && offset === 0) return undefined;
  const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get("Content-Range") ?? "");
  const [start, end, total] = range?.slice(1).map(Number) ?? [];
  if (
    response.status !== 206 ||
    start !== offset ||
    end === undefined ||
    total === undefined ||
    end >= total ||
    end < start ||
    end - start >= limit ||
    total > maxFileBytes
  ) {
    await response.body?.cancel();
    throw new GraphRequestError(response.status);
  }
  return { end, nextOffset: end + 1 < total ? end + 1 : undefined, total };
};

export const createOneDriveTransferClient = (send: GraphRequest, request: typeof fetch) => {
  const uploads = new Map<string, Upload>();
  const withUpload = async <T>(id: string, operation: (upload: Upload, url: URL) => Promise<T>) => {
    const upload = uploads.get(id);
    if (!upload?.url || upload.expires <= Date.now() || upload.inFlight)
      throw new Error("OneDrive upload session is unavailable.");
    upload.inFlight = true;
    try {
      return await operation(upload, upload.url);
    } finally {
      upload.inFlight = false;
    }
  };
  const uploadProgress = async (upload: Upload, response: Response) => {
    const { nextExpectedRanges, expirationDateTime } = progress.parse(await response.json());
    const starts = nextExpectedRanges.map((range) => Number(range.split("-", 1)[0]));
    const nextOffset = Math.min(...starts);
    if (!Number.isSafeInteger(nextOffset) || nextOffset < 0 || nextOffset >= upload.total)
      throw new Error("OneDrive returned an invalid upload range.");
    upload.expires = Date.parse(expirationDateTime);
    upload.nextOffset = nextOffset;
    return { nextExpectedRanges, nextOffset, expirationDateTime, completed: false };
  };
  return {
    readDriveContent: async (id: string, offset: number, limit: number, signal: AbortSignal) => {
      const location = z
        .string()
        .parse(await send(scope, `${itemPath(id)}/content`, signal, { responseType: "redirect" }));
      const end = offset + limit - 1;
      const response = await request(storageUrl(location), {
        signal,
        redirect: "error",
        headers: { Range: `bytes=${offset}-${end}` },
      });
      const details = await rangeDetails(response, offset, limit);
      const bytes = await readBytes(response, limit);
      if (details && offset + bytes.length !== details.end + 1)
        throw new Error("OneDrive returned an incomplete range.");
      return {
        contentBase64: bytes.toString("base64"),
        offset,
        size: details?.total ?? bytes.length,
        nextOffset: details?.nextOffset,
      };
    },
    startDriveUpload: async (
      name: string,
      total: number,
      folderId: string | undefined,
      signal: AbortSignal,
    ) => {
      for (const [id, upload] of uploads)
        if (!upload.inFlight && Date.now() >= upload.expires) uploads.delete(id);
      if (uploads.size >= 16) throw new Error("Too many active OneDrive upload sessions.");
      const id = randomUUID();
      const upload: Upload = {
        total,
        expires: 0,
        inFlight: true,
        nextOffset: 0,
      };
      uploads.set(id, upload);
      try {
        const parent =
          folderId ??
          resultId.parse(await send(scope, "me/drive/root", signal, { params: { $select: "id" } }))
            .id;
        const path = `${itemPath(parent)}:/${encodeId(name)}:/createUploadSession`;
        const { uploadUrl, expirationDateTime } = startResponse.parse(
          await send(scope, path, signal, {
            method: "POST",
            headers: jsonHeaders,
            body: JSON.stringify({ item: { "@microsoft.graph.conflictBehavior": "fail" } }),
          }),
        );
        upload.url = storageUrl(uploadUrl);
        upload.expires = Date.parse(expirationDateTime);
        return {
          uploadId: id,
          expirationDateTime,
          nextOffset: 0,
          maxChunkBytes: chunkLimit,
          chunkMultipleBytes: fragmentUnit,
        };
      } catch (error) {
        uploads.delete(id);
        throw error;
      } finally {
        upload.inFlight = false;
      }
    },
    getDriveUploadStatus: (id: string, signal: AbortSignal) =>
      withUpload(id, async (upload, url) => {
        const response = await request(url, { signal, redirect: "error" });
        if (!response.ok) {
          await response.body?.cancel();
          throw new GraphRequestError(response.status);
        }
        return uploadProgress(upload, response);
      }),
    uploadDriveChunk: (id: string, offset: number, base64: string, signal: AbortSignal) =>
      withUpload(id, async (upload, url) => {
        const bytes = Uint8Array.from(Buffer.from(base64, "base64"));
        const end = offset + bytes.length;
        if (
          !bytes.length ||
          bytes.length > chunkLimit ||
          end > upload.total ||
          offset !== upload.nextOffset ||
          (end < upload.total && bytes.length % fragmentUnit)
        )
          throw new Error("Invalid OneDrive upload chunk range.");
        const response = await request(url, {
          method: "PUT",
          signal,
          redirect: "error",
          body: bytes.buffer,
          headers: {
            "Content-Length": String(bytes.length),
            "Content-Range": `bytes ${offset}-${end - 1}/${upload.total}`,
          },
        });
        if (response.status === 202) return uploadProgress(upload, response);
        if (response.status === 200 || response.status === 201) {
          uploads.delete(id);
          return { ...itemSummary.parse(await response.json()), completed: true };
        }
        await response.body?.cancel();
        throw new GraphRequestError(response.status);
      }),
  };
};

export const registerOneDriveTransferTools = (
  server: McpServer,
  drive: ReturnType<typeof createOneDriveTransferClient>,
) => {
  server.registerTool(
    "read_onedrive_file_content",
    {
      description:
        "Read a OneDrive file as bounded base64 chunks. Use nextOffset to download the next chunk.",
      inputSchema: {
        item_id: itemId,
        offset: offsetInput.default(0),
        bytes: z.number().int().min(1).max(chunkLimit).default(chunkLimit),
      },
      annotations: readOnly,
    },
    ({ item_id, offset, bytes }, { signal }) =>
      graphReadResult(scope, signal, () => drive.readDriveContent(item_id, offset, bytes, signal)),
  );
  server.registerTool(
    "start_onedrive_upload",
    {
      description:
        "Start a binary OneDrive upload with its total size in bytes. Existing names conflict. The upload ID belongs to this server process.",
      inputSchema: {
        name: driveName,
        folder_id: itemId.optional(),
        size_bytes: offsetInput.min(1),
      },
      annotations: creates,
    },
    ({ name, folder_id, size_bytes }, { signal }) =>
      graphResult(scope, signal, () => drive.startDriveUpload(name, size_bytes, folder_id, signal)),
  );
  server.registerTool(
    "get_onedrive_upload_status",
    {
      description:
        "Check which byte ranges an active OneDrive upload still needs after interruption.",
      inputSchema: { upload_id: z.uuid() },
      annotations: readOnly,
    },
    ({ upload_id }, { signal }) =>
      graphReadResult(scope, signal, () => drive.getDriveUploadStatus(upload_id, signal)),
  );
  server.registerTool(
    "upload_onedrive_chunk",
    {
      description:
        "Upload the next sequence of base64 bytes from an active OneDrive upload. Non-final chunks must be multiples of 320 KiB, up to 960 KiB per call.",
      inputSchema: { upload_id: z.uuid(), offset: offsetInput, content_base64: contentInput },
      annotations: creates,
    },
    ({ upload_id, offset, content_base64 }, { signal }) =>
      graphResult(scope, signal, () =>
        drive.uploadDriveChunk(upload_id, offset, content_base64, signal),
      ),
  );
};
