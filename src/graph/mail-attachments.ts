import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { createGraphPager, cursorInput } from "./paging.ts";
import type { GraphRequest } from "./request.ts";
import { encodeId, jsonHeaders } from "./request.ts";
import { itemId, listLimit, resultId, subject } from "./schemas.ts";
import { creates, graphReadResult, graphResult, readOnly } from "./tool-result.ts";

const scope = "Mail.ReadWrite";
const attachmentPath = (messageId: string) => `me/messages/${encodeId(messageId)}/attachments`;
const attachment = resultId.extend({
  name: z.string(),
  contentType: z.string().nullish(),
  size: z.number(),
  isInline: z.boolean().optional(),
});
const maxInlineChars = 4_000_000;
const content = z
  .base64()
  .min(1)
  .max(maxInlineChars)
  .refine(
    (input) => Buffer.byteLength(input, "base64") < 3_000_000,
    "A draft attachment must be smaller than 3 MB.",
  );
const attachmentContent = z.object({ contentBytes: z.base64().max(maxInlineChars) });

export const createMailAttachmentsClient = (send: GraphRequest) => {
  const page = createGraphPager(send);
  return {
    listMailAttachments: (
      messageId: string,
      limit: number,
      cursor: string | undefined,
      signal: AbortSignal,
    ) =>
      page(
        attachment,
        {
          scope,
          kind: `mailAttachments:${messageId}`,
          path: attachmentPath(messageId),
          params: { $select: "id,name,contentType,size,isInline", $top: String(limit) },
          cursor,
        },
        signal,
      ),
    getMailAttachment: async (messageId: string, id: string, signal: AbortSignal) => {
      const path = `${attachmentPath(messageId)}/${encodeId(id)}`;
      const response = await send(scope, path, signal);
      const info = attachment.parse(response);
      const { contentBytes } = attachmentContent.parse(response);
      return { ...info, contentBase64: contentBytes };
    },
    addMailAttachment: async (
      messageId: string,
      name: string,
      mediaType: string,
      base64: string,
      signal: AbortSignal,
    ) =>
      attachment.parse(
        await send(scope, attachmentPath(messageId), signal, {
          method: "POST",
          headers: jsonHeaders,
          body: JSON.stringify({
            "@odata.type": "#microsoft.graph.fileAttachment",
            name,
            contentType: mediaType,
            contentBytes: base64,
          }),
        }),
      ),
  };
};

export const registerMailAttachmentTools = (
  server: McpServer,
  attachments: ReturnType<typeof createMailAttachmentsClient>,
) => {
  server.registerTool(
    "list_mail_attachments",
    {
      description:
        "List metadata for Outlook message attachments. Use nextCursor for the next page.",
      inputSchema: { message_id: itemId, limit: listLimit, cursor: cursorInput },
      annotations: readOnly,
    },
    ({ message_id, limit, cursor }, { signal }) =>
      graphReadResult(scope, signal, () =>
        attachments.listMailAttachments(message_id, limit, cursor, signal),
      ),
  );
  server.registerTool(
    "get_mail_attachment",
    {
      description:
        "Read a file attachment smaller than 3 MB as base64 using the message and attachment IDs.",
      inputSchema: { message_id: itemId, attachment_id: itemId },
      annotations: readOnly,
    },
    ({ message_id, attachment_id }, { signal }) =>
      graphReadResult(scope, signal, () =>
        attachments.getMailAttachment(message_id, attachment_id, signal),
      ),
  );
  server.registerTool(
    "add_mail_attachment",
    {
      description:
        "Attach a file smaller than 3 MB to an existing Outlook draft. Supply its base64 content.",
      inputSchema: {
        message_id: itemId,
        name: subject,
        content_type: z.string().min(1).max(255).default("application/octet-stream"),
        content_base64: content,
      },
      annotations: creates,
    },
    ({ message_id, name, content_type, content_base64 }, { signal }) =>
      graphResult(scope, signal, () =>
        attachments.addMailAttachment(message_id, name, content_type, content_base64, signal),
      ),
  );
};
