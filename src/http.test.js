import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createDeepSeek } from "./deepseek.js";
import { createDeepSeekServer } from "./deepseek-server.js";
import { createHttp } from "./http.js";

test("connects over HTTP, sends uploaded files and maps upstream OCR failures", async () => {
  const deepseek = createDeepSeek("test-key", {
    request: async (url, options) => {
      assert.equal(url.pathname, "/v1/tools/ocr");
      assert.equal(options.headers.authorization, "Bearer test-key");
      assert.equal(options.body.get("purpose"), "text_recognition");
      assert.equal(await options.body.get("file").text(), "sample");
      return Response.json({ error: { code: "gateway_timeout_error" } });
    },
  });
  const token = "test-token";
  const server = createHttp(() => createDeepSeekServer(deepseek, { local: false }), token);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = new URL("/mcp", `http://127.0.0.1:${server.address().port}`);
  const headers = { authorization: "Bearer test-token" };
  const client = new Client({ name: "test", version: "1" });
  try {
    assert.equal((await fetch(url, { method: "POST" })).status, 401);
    assert.equal(
      (
        await fetch(url, {
          method: "POST",
          headers: { ...headers, origin: "https://example.test" },
        })
      ).status,
      403,
    );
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
    assert.equal(JSON.parse(result.content[0].text).error.code, "gateway_timeout_error");
  } finally {
    await client.close();
    server.closeAllConnections();
    server.close();
  }
});
