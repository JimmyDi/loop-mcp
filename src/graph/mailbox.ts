import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { createGraphPager, cursorInput } from "./paging.ts";
import type { GraphRequest } from "./request.ts";
import { encodeId, jsonHeaders } from "./request.ts";
import { itemId, listLimit, resultId } from "./schemas.ts";
import { graphReadResult, graphResult, modifies, readOnly } from "./tool-result.ts";

const scope = "Mail.ReadWrite";
const sendScope = "Mail.Send";
const foldersPath = "me/mailFolders";
const messagesPath = "me/messages";
const messagePath = (id: string) => `${messagesPath}/${encodeId(id)}`;
const folderPath = (id: string) => `${foldersPath}/${encodeId(id)}`;
const mailFolder = resultId.extend({
  displayName: z.string(),
  childFolderCount: z.number().optional(),
});
const message = resultId.extend({
  subject: z.string().nullish(),
  receivedDateTime: z.string().nullish(),
  isRead: z.boolean().nullish(),
  isDraft: z.boolean().nullish(),
  hasAttachments: z.boolean().nullish(),
});
const messageFields = "id,subject,receivedDateTime,isRead,isDraft,hasAttachments";
const queryInput = z
  .string()
  .trim()
  .min(1)
  .max(300)
  .refine(
    (value) =>
      !value.includes('"') && !Array.from(value).some((character) => character.charCodeAt(0) < 32),
    "Provide a search query without double quotes or control characters.",
  );
const comment = z.string().min(1).max(65_536);
const recipients = z.array(z.email()).min(1).max(25);

type PageInput = { limit: number; cursor?: string };

export const createMailboxClient = (send: GraphRequest) => {
  const page = createGraphPager(send);
  const sendMessage = async (
    id: string,
    action: "reply" | "forward",
    body: unknown,
    signal: AbortSignal,
  ) => {
    await send(sendScope, `${messagePath(id)}/${action}`, signal, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify(body),
      expectedStatus: 202,
    });
    return { id, status: "accepted" as const };
  };
  return {
    listMailFolders: async (input: PageInput & { parent_id?: string }, signal: AbortSignal) =>
      page(
        mailFolder,
        {
          scope,
          kind: "mailFolders",
          path: input.parent_id ? `${folderPath(input.parent_id)}/childFolders` : foldersPath,
          params: { $select: "id,displayName,childFolderCount", $top: String(input.limit) },
          cursor: input.cursor,
        },
        signal,
      ),
    listMailMessages: async (input: PageInput & { folder_id?: string }, signal: AbortSignal) =>
      page(
        message,
        {
          scope,
          kind: "mailMessages",
          path: `${folderPath(input.folder_id ?? "inbox")}/messages`,
          params: {
            $select: messageFields,
            $top: String(input.limit),
            $orderby: "receivedDateTime desc",
          },
          cursor: input.cursor,
        },
        signal,
      ),
    searchMail: async (
      input: PageInput & { query?: string; folder_id?: string },
      signal: AbortSignal,
    ) =>
      page(
        message,
        {
          scope,
          kind: "mailSearch",
          path: input.folder_id ? `${folderPath(input.folder_id)}/messages` : messagesPath,
          params: {
            $select: messageFields,
            $top: String(input.limit),
            $search: `"${input.query ?? ""}"`,
          },
          cursor: input.cursor,
        },
        signal,
      ),
    replyMail: (id: string, text: string, signal: AbortSignal) =>
      sendMessage(id, "reply", { comment: text }, signal),
    forwardMail: (id: string, text: string | undefined, addresses: string[], signal: AbortSignal) =>
      sendMessage(
        id,
        "forward",
        {
          comment: text ?? "",
          toRecipients: addresses.map((address) => ({ emailAddress: { address } })),
        },
        signal,
      ),
    moveMail: async (id: string, destination: string, signal: AbortSignal) =>
      resultId.parse(
        await send(scope, `${messagePath(id)}/move`, signal, {
          method: "POST",
          headers: jsonHeaders,
          body: JSON.stringify({ destinationId: destination }),
        }),
      ),
    markMailRead: async (id: string, isRead: boolean, signal: AbortSignal) =>
      resultId.extend({ isRead: z.boolean() }).parse(
        await send(scope, messagePath(id), signal, {
          method: "PATCH",
          headers: jsonHeaders,
          body: JSON.stringify({ isRead }),
        }),
      ),
  };
};

export const registerMailboxTools = (
  server: McpServer,
  mailbox: ReturnType<typeof createMailboxClient>,
) => {
  server.registerTool(
    "list_mail_folders",
    {
      description:
        "List Outlook mail folders, or child folders of a parent. Use nextCursor for the next page.",
      inputSchema: { parent_id: itemId.optional(), limit: listLimit, cursor: cursorInput },
      annotations: readOnly,
    },
    (input, { signal }) =>
      graphReadResult(scope, signal, () => mailbox.listMailFolders(input, signal)),
  );
  server.registerTool(
    "list_mail_messages",
    {
      description:
        "List messages in an Outlook mail folder. Use a folder ID or inbox, drafts, or sentitems. Use nextCursor for the next page.",
      inputSchema: { folder_id: itemId.optional(), limit: listLimit, cursor: cursorInput },
      annotations: readOnly,
    },
    (input, { signal }) =>
      graphReadResult(scope, signal, () => mailbox.listMailMessages(input, signal)),
  );
  server.registerTool(
    "search_mail",
    {
      description:
        "Search Outlook messages with Microsoft Graph search. Use nextCursor for the next page.",
      inputSchema: z
        .object({
          query: queryInput.optional(),
          folder_id: itemId.optional(),
          limit: listLimit,
          cursor: cursorInput,
        })
        .refine(
          ({ query, cursor }) => query !== undefined || cursor !== undefined,
          "Provide a query or a page cursor.",
        ),
      annotations: readOnly,
    },
    (input, { signal }) => graphReadResult(scope, signal, () => mailbox.searchMail(input, signal)),
  );
  server.registerTool(
    "reply_mail",
    {
      description: "Send a plain-text reply to a message when the user explicitly asks to reply.",
      inputSchema: { message_id: itemId, text: comment },
      annotations: modifies,
    },
    ({ message_id, text }, { signal }) =>
      graphResult(sendScope, signal, () => mailbox.replyMail(message_id, text, signal)),
  );
  server.registerTool(
    "forward_mail",
    {
      description:
        "Forward an Outlook message to specific recipients when the user explicitly asks to forward it.",
      inputSchema: { message_id: itemId, text: comment.optional(), recipients },
      annotations: modifies,
    },
    ({ message_id, text, recipients }, { signal }) =>
      graphResult(sendScope, signal, () =>
        mailbox.forwardMail(message_id, text, recipients, signal),
      ),
  );
  server.registerTool(
    "move_mail",
    {
      description:
        "Move an Outlook message by exact ID to another folder. The response contains the ID after the move.",
      inputSchema: { message_id: itemId, folder_id: itemId },
      annotations: modifies,
    },
    ({ message_id, folder_id }, { signal }) =>
      graphResult(scope, signal, () => mailbox.moveMail(message_id, folder_id, signal)),
  );
  server.registerTool(
    "mark_mail_read",
    {
      description: "Set an Outlook message's read or unread status by exact ID.",
      inputSchema: { message_id: itemId, is_read: z.boolean() },
      annotations: modifies,
    },
    ({ message_id, is_read }, { signal }) =>
      graphResult(scope, signal, () => mailbox.markMailRead(message_id, is_read, signal)),
  );
};
