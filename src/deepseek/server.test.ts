import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createHttp } from "../shared/http.ts";
import { createDeepSeek } from "./client.ts";
import { createDeepSeekServer } from "./server.ts";

test("connects over HTTP, sends uploaded files and maps upstream OCR failures", async () => {
  const deepseek = createDeepSeek("test-key", {
    request: async (url, options) => {
      assert.equal(new URL(String(url)).pathname, "/v1/tools/ocr");
      assert.equal(new Headers(options?.headers).get("authorization"), "Bearer test-key");
      const body = options?.body;
      assert.ok(body instanceof FormData);
      assert.equal(body.get("purpose"), "text_recognition");
      const file = body.get("file");
      assert.ok(file instanceof File);
      assert.equal(await file.text(), "sample");
      return Response.json({ error: { code: "gateway_timeout_error" } });
    },
  });
  const token = "test-token";
  const server = createHttp(() => createDeepSeekServer(deepseek, { local: false }), token);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const url = new URL("/mcp", `http://127.0.0.1:${address.port}`);
  const headers = { authorization: "Bearer test-token" };
  const client = new Client({ name: "test", version: "1" });
  try {
    await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers } }));
    const { tools } = await client.listTools();
    assert.equal(tools.length, 5);
    const invalid = await client.callTool({
      name: "deepseek_ocr",
      arguments: { file: { path: "test.pdf" } },
    });
    assert.equal(invalid.isError, true);
    const result = await client.callTool({
      name: "deepseek_ocr",
      arguments: { file: { filename: "test.pdf", base64: "c2FtcGxl" } },
    });
    assert.equal(result.isError, true);
    assert.ok(Array.isArray(result.content));
    const [content] = result.content;
    assert.equal(content.type, "text");
    assert.equal(JSON.parse(content.text).error.code, "gateway_timeout_error");
  } finally {
    await client.close();
    server.closeAllConnections();
    server.close();
  }
});
