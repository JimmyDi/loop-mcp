import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { createHttp } from "./http.ts";

test("rejects unauthorized and malformed HTTP requests before creating an MCP server", async () => {
  const server = createHttp(
    () => assert.fail("Invalid request reached the server factory"),
    "test-token",
  );
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const root = new URL("http://127.0.0.1");
    root.port = String(address.port);
    const url = new URL("/mcp", root);
    const headers = { authorization: "Bearer test-token" };
    assert.equal((await fetch(root, { method: "POST", headers })).status, 404);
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
    assert.equal((await fetch(url, { headers })).status, 405);
    assert.equal((await fetch(url, { method: "POST", headers })).status, 415);
    assert.equal(
      (
        await fetch(url, {
          method: "POST",
          headers: { ...headers, "content-type": "application/json" },
          body: "{",
        })
      ).status,
      400,
    );
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
