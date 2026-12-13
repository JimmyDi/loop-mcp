import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createOneDriveClient, registerOneDriveTools } from "./onedrive.ts";
import { GraphRequestError } from "./request.ts";

test("OneDrive tools register alone and a name conflict never becomes an overwrite", async () => {
  const calls: string[] = [];
  const drive = createOneDriveClient(async (scope, path, _, options) => {
    assert.equal(scope, "Files.ReadWrite");
    calls.push(path);
    assert.equal(options?.method, "PUT");
    assert.equal(options.params?.["@microsoft.graph.conflictBehavior"], "fail");
    throw new GraphRequestError(409);
  });
  const server = new McpServer({ name: "onedrive-test", version: "1" });
  const client = new Client({ name: "test-client", version: "1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  registerOneDriveTools(server, drive);
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(({ name }) => name).sort(), [
      "create_onedrive_folder",
      "create_onedrive_text_file",
      "delete_onedrive_item",
      "list_onedrive_files",
      "rename_onedrive_item",
      "replace_onedrive_text_file",
    ]);
    const create = (name: string) =>
      client.callTool({
        name: "create_onedrive_text_file",
        arguments: { name, content: "Example" },
      });
    assert.equal((await create("nested/example.txt")).isError, true);
    assert.deepEqual(calls, []);
    assert.equal((await create("example.txt")).isError, true);
    assert.deepEqual(calls, ["me/drive/root:/example.txt:/content"]);
  } finally {
    await client.close();
    await server.close();
  }
});
