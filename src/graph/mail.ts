import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { GraphRequest } from "./request.ts";
import { encodeId, jsonHeaders } from "./request.ts";
import { collection, itemId, resultId, subject } from "./schemas.ts";
import { creates, graphReadResult, graphResult, modifies, readOnly } from "./tool-result.ts";

const scope = "Mail.ReadWrite";
const mailSummary = z.object({ subject: z.string().nullable(), receivedDateTime: z.string() });
const mailReference = mailSummary.extend({ id: z.string() });
const mailBody = mailSummary.extend({
  body: z.object({ contentType: z.literal("text"), content: z.string() }),
});
const maxBodyLength = 12_000;

const mailPath = (id: string) => `me/messages/${encodeId(id)}`;
const draftBody = ({ subject, body, recipients }: DraftChanges) =>
  JSON.stringify({
    subject,
    body: body === undefined ? undefined : { contentType: "text", content: body },
    toRecipients: recipients?.map((address) => ({ emailAddress: { address } })),
  });

type DraftChanges = { subject?: string; body?: string; recipients?: string[] };
const draft = z.object({
  subject: subject.optional(),
  body: z.string().max(65_536).optional(),
  recipients: z
    .array(z.email())
    .max(25)
    .optional()
    .describe("To recipients. An empty list clears the recipients on update."),
});
const draftUpdate = draft
  .extend({ message_id: itemId })
  .refine(
    ({ subject, body, recipients }) =>
      subject !== undefined || body !== undefined || recipients !== undefined,
    "Include at least one draft change.",
  );

export const createMailClient = (send: GraphRequest) => ({
  listRecentMail: async (limit: number, includeIds: boolean, signal: AbortSignal) => {
    const item = includeIds ? mailReference : mailSummary;
    const response = await send(scope, "me/messages", signal, {
      params: {
        $top: String(limit),
        $select: includeIds ? "id,subject,receivedDateTime" : "subject,receivedDateTime",
        $orderby: "receivedDateTime desc",
      },
    });
    return { messages: collection(item).parse(response).value.slice(0, limit) };
  },
  getMailBody: async (messageId: string, signal: AbortSignal) => {
    const { body, ...summary } = mailBody.parse(
      await send(scope, mailPath(messageId), signal, {
        params: { $select: "subject,receivedDateTime,body" },
        headers: { Prefer: 'outlook.body-content-type="text"' },
      }),
    );
    return {
      ...summary,
      body: body.content.slice(0, maxBodyLength).toWellFormed(),
      truncated: body.content.length > maxBodyLength,
    };
  },
  createMailDraft: async (draft: DraftChanges, signal: AbortSignal) =>
    resultId.parse(
      await send(scope, "me/messages", signal, {
        method: "POST",
        headers: jsonHeaders,
        body: draftBody(draft),
      }),
    ),
  updateMailDraft: async (id: string, draft: DraftChanges, signal: AbortSignal) =>
    resultId.parse(
      await send(scope, mailPath(id), signal, {
        method: "PATCH",
        headers: jsonHeaders,
        body: draftBody(draft),
      }),
    ),
  sendMailDraft: async (id: string, signal: AbortSignal) => {
    await send("Mail.Send", `${mailPath(id)}/send`, signal, {
      method: "POST",
      expectedStatus: 202,
    });
    return { id, status: "accepted" as const };
  },
  deleteMail: async (id: string, signal: AbortSignal) => {
    await send(scope, mailPath(id), signal, { method: "DELETE" });
    return { id, deleted: true };
  },
});

export const registerMailTools = (
  server: McpServer,
  graph: ReturnType<typeof createMailClient>,
) => {
  server.registerTool(
    "list_recent_mail",
    {
      description:
        "List recent Outlook mail subjects and received times. Request include_ids when a message needs to be opened with get_mail_body. First use may open Microsoft sign-in.",
      inputSchema: {
        limit: z.number().int().min(1).max(25).default(5),
        include_ids: z.boolean().default(false),
      },
      annotations: readOnly,
    },
    ({ limit, include_ids }, { signal }) =>
      graphReadResult(scope, signal, () => graph.listRecentMail(limit, include_ids, signal)),
  );
  server.registerTool(
    "get_mail_body",
    {
      description:
        "Read an Outlook message as plain text. Use a message ID from list_recent_mail. May require Mail.ReadWrite consent.",
      inputSchema: { message_id: itemId },
      annotations: readOnly,
    },
    ({ message_id }, { signal }) =>
      graphReadResult(scope, signal, () => graph.getMailBody(message_id, signal)),
  );
  server.registerTool(
    "create_mail_draft",
    {
      description: "Create an Outlook draft. The message remains a draft.",
      inputSchema: draft.extend({ subject }),
      annotations: creates,
    },
    (input, { signal }) => graphResult(scope, signal, () => graph.createMailDraft(input, signal)),
  );
  server.registerTool(
    "update_mail_draft",
    {
      description: "Update the subject, text or recipients of an existing Outlook draft by ID.",
      inputSchema: draftUpdate,
      annotations: modifies,
    },
    ({ message_id, ...changes }, { signal }) =>
      graphResult(scope, signal, () => graph.updateMailDraft(message_id, changes, signal)),
  );
  server.registerTool(
    "send_mail_draft",
    {
      description:
        "Send an existing Outlook draft by exact message ID when the user explicitly asks to send it. Microsoft accepts the request asynchronously.",
      inputSchema: { message_id: itemId },
      annotations: modifies,
    },
    ({ message_id }, { signal }) =>
      graphResult("Mail.Send", signal, () => graph.sendMailDraft(message_id, signal)),
  );
  server.registerTool(
    "delete_mail",
    {
      description: "Delete an Outlook message with an exact message ID.",
      inputSchema: { message_id: itemId },
      annotations: modifies,
    },
    ({ message_id }, { signal }) =>
      graphResult(scope, signal, () => graph.deleteMail(message_id, signal)),
  );
};
