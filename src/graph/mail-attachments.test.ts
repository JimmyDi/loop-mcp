import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createMailAttachmentsClient, registerMailAttachmentTools } from "./mail-attachments.ts";

test("Outlook attachments preserve binary data and reject invalid base64 before calling Graph", async () => {
  const info = {
    id: "attachment",
    name: "example.bin",
    size: 2,
    contentType: "application/octet-stream",
  };
  let requests = 0;
  const mailbox = createMailAttachmentsClient(async (scope, path, _, options) => {
    requests++;
    assert.equal(scope, "Mail.ReadWrite");
    if (options?.method === "POST") {
      assert.equal(path, "me/messages/draft/attachments");
      assert.deepEqual(JSON.parse(options.body ?? "{}"), {
        "@odata.type": "#microsoft.graph.fileAttachment",
        name: info.name,
        contentType: info.contentType,
        contentBytes: "AP8=",
      });
      return info;
    }
    assert.equal(path, "me/messages/draft/attachments/attachment");
    return { ...info, contentBytes: "AP8=" };
  });
  const server = new McpServer({ name: "attachments-test", version: "1" });
  const client = new Client({ name: "test-client", version: "1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  registerMailAttachmentTools(server, mailbox);
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    const add = (base64: string) =>
      client.callTool({
        name: "add_mail_attachment",
        arguments: { message_id: "draft", name: info.name, content_base64: base64 },
      });
    assert.equal((await add("invalid data")).isError, true);
    assert.equal(requests, 0);
    assert.equal((await add("AP8=")).isError, undefined);
    const read = await mailbox.getMailAttachment(
      "draft",
      "attachment",
      new AbortController().signal,
    );
    assert.deepEqual(read, { ...info, contentBase64: "AP8=" });
  } finally {
    await client.close();
    await server.close();
  }
});
