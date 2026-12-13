import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createMailClient, registerMailTools } from "./mail.ts";

test("mail tools can register alone and only the send tool requests Mail.Send", async () => {
  const calls: string[][] = [];
  const mail = createMailClient(async (scope, path, _, options) => {
    calls.push([scope, path, options?.method ?? "GET"]);
    if (scope === "Mail.Send") {
      assert.equal(options?.expectedStatus, 202);
      return undefined;
    }
    return { id: "draft", ignored: "provider metadata" };
  });
  const server = new McpServer({ name: "mail-test", version: "1" });
  const client = new Client({ name: "test-client", version: "1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  registerMailTools(server, mail);
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(({ name }) => name).sort(), [
      "create_mail_draft",
      "delete_mail",
      "get_mail_body",
      "list_recent_mail",
      "send_mail_draft",
      "update_mail_draft",
    ]);
    const created = await client.callTool({
      name: "create_mail_draft",
      arguments: { subject: "Example" },
    });
    assert.deepEqual(created.content, [{ type: "text", text: '{"id":"draft"}' }]);
    const sent = await client.callTool({
      name: "send_mail_draft",
      arguments: { message_id: "draft" },
    });
    assert.deepEqual(sent.content, [{ type: "text", text: '{"id":"draft","status":"accepted"}' }]);
    assert.deepEqual(calls, [
      ["Mail.ReadWrite", "me/messages", "POST"],
      ["Mail.Send", "me/messages/draft/send", "POST"],
    ]);
  } finally {
    await client.close();
    await server.close();
  }
});
