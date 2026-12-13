import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { GraphRequest } from "./request.ts";
import { encodeId, jsonHeaders } from "./request.ts";
import { collection, itemId, listLimit, resultId, subject } from "./schemas.ts";
import { creates, graphReadResult, graphResult, modifies, readOnly } from "./tool-result.ts";

const scope = "Contacts.ReadWrite";
const path = "me/contacts";
const contact = resultId.extend({
  displayName: z.string().nullish(),
  givenName: z.string().nullish(),
  surname: z.string().nullish(),
  emailAddresses: z.array(z.object({ address: z.string() })).nullish(),
});
const contacts = collection(contact);
const contactFields = z.object({
  given_name: subject.optional(),
  surname: subject.optional(),
  emails: z
    .array(z.email())
    .max(10)
    .optional()
    .describe("An empty array clears all contact email addresses on update."),
});
type ContactFields = z.infer<typeof contactFields>;
const contactUpdate = contactFields
  .extend({ contact_id: itemId })
  .refine(
    ({ given_name, surname, emails }) =>
      given_name !== undefined || surname !== undefined || emails !== undefined,
    "Include at least one contact change.",
  );

const contactBody = (input: ContactFields) =>
  JSON.stringify({
    givenName: input.given_name,
    surname: input.surname,
    emailAddresses: input.emails?.map((address) => ({ address })),
  });

export const createContactsClient = (send: GraphRequest) => ({
  listOutlookContacts: async (limit: number, signal: AbortSignal) => {
    const page = contacts.parse(
      await send(scope, path, signal, {
        params: { $select: "id,displayName,givenName,surname,emailAddresses", $top: String(limit) },
      }),
    );
    return {
      contacts: page.value.slice(0, limit),
      hasMore: Boolean(page["@odata.nextLink"]) || page.value.length > limit,
    };
  },
  createOutlookContact: async (input: ContactFields, signal: AbortSignal) =>
    contact.parse(
      await send(scope, path, signal, {
        method: "POST",
        headers: jsonHeaders,
        body: contactBody(input),
      }),
    ),
  updateOutlookContact: async (id: string, input: ContactFields, signal: AbortSignal) =>
    contact.parse(
      await send(scope, `${path}/${encodeId(id)}`, signal, {
        method: "PATCH",
        headers: jsonHeaders,
        body: contactBody(input),
      }),
    ),
});

export const registerContactsTools = (
  server: McpServer,
  graph: ReturnType<typeof createContactsClient>,
) => {
  server.registerTool(
    "list_outlook_contacts",
    {
      description:
        "List the first page of contacts in the default Outlook contacts folder, including names and email addresses.",
      inputSchema: { limit: listLimit },
      annotations: readOnly,
    },
    ({ limit }, { signal }) =>
      graphReadResult(scope, signal, () => graph.listOutlookContacts(limit, signal)),
  );
  server.registerTool(
    "create_outlook_contact",
    {
      description:
        "Create an Outlook contact with a given name, optional surname and optional email addresses.",
      inputSchema: contactFields.extend({ given_name: subject }),
      annotations: creates,
    },
    (input, { signal }) =>
      graphResult(scope, signal, () => graph.createOutlookContact(input, signal)),
  );
  server.registerTool(
    "update_outlook_contact",
    {
      description: "Update an Outlook contact's name or email addresses by ID.",
      inputSchema: contactUpdate,
      annotations: modifies,
    },
    ({ contact_id, ...input }, { signal }) =>
      graphResult(scope, signal, () => graph.updateOutlookContact(contact_id, input, signal)),
  );
};
