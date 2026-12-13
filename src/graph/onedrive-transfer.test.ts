import assert from "node:assert/strict";
import { test } from "node:test";
import { createGraphClient } from "./client.ts";

const signal = new AbortController().signal;

test("download ranges are read without forwarding the Graph authorization header", async () => {
  let requests = 0;
  const graph = createGraphClient(
    async () => "synthetic-token",
    async (input, init) => {
      requests++;
      const url = new URL(String(input));
      const headers = new Headers(init?.headers);
      if (url.hostname === "graph.microsoft.com") {
        assert.equal(url.pathname, "/v1.0/me/drive/items/file/content");
        assert.equal(init?.redirect, "manual");
        assert.ok(headers.has("Authorization"));
        return new Response(null, {
          status: 302,
          headers: { Location: "https://files.1drv.com/download" },
        });
      }
      assert.equal(headers.has("Authorization"), false);
      assert.equal(headers.get("Range"), "bytes=2-3");
      assert.equal(init?.redirect, "error");
      return new Response(Uint8Array.of(0, 255), {
        status: 206,
        headers: { "Content-Range": "bytes 2-3/5" },
      });
    },
  );
  assert.deepEqual(await graph.readDriveContent("file", 2, 2, signal), {
    contentBase64: "AP8=",
    offset: 2,
    size: 5,
    nextOffset: 4,
  });
  assert.equal(requests, 2);
});

test("downloads reject an unexpected redirect host and an oversized body", async () => {
  let location = "https://files.1drv.com.example.invalid/download";
  let storageRequests = 0;
  const graph = createGraphClient(
    async () => "synthetic-token",
    async (input) => {
      if (new URL(String(input)).hostname === "graph.microsoft.com") {
        return new Response(null, { status: 302, headers: { Location: location } });
      }
      storageRequests++;
      return new Response("oversized");
    },
  );
  await assert.rejects(
    graph.readDriveContent("file", 0, 2, signal),
    /unsupported transfer destination/,
  );
  assert.equal(storageRequests, 0);
  location = "https://files.1drv.com/download";
  await assert.rejects(graph.readDriveContent("file", 0, 2, signal), /exceeded the chunk limit/);
});

test("binary upload uses an opaque session and advances only after a reported range", async () => {
  const chunk = 320 * 1024;
  const expirationDateTime = "2099-01-01T00:00:00Z";
  let puts = 0;
  const graph = createGraphClient(
    async () => "synthetic-token",
    async (input, init) => {
      const url = new URL(String(input));
      const headers = new Headers(init?.headers);
      if (url.hostname === "graph.microsoft.com") {
        if (url.pathname.endsWith("/root")) return Response.json({ id: "root-id" });
        assert.equal(url.pathname, "/v1.0/me/drive/items/root-id:/sample.bin:/createUploadSession");
        return Response.json({ uploadUrl: "https://files.1drv.com/upload", expirationDateTime });
      }
      assert.equal(headers.has("Authorization"), false);
      const pending = { expirationDateTime, nextExpectedRanges: [`${String(chunk)}-`] };
      if (init?.method !== "PUT") return Response.json(pending);
      puts++;
      if (puts === 1) {
        assert.equal(headers.get("Content-Range"), "bytes 0-327679/327681");
        return Response.json(pending, { status: 202 });
      }
      assert.equal(headers.get("Content-Range"), "bytes 327680-327680/327681");
      assert.deepEqual(new Uint8Array(init.body as ArrayBuffer), Uint8Array.of(255));
      return Response.json({ id: "file", name: "sample.bin" }, { status: 201 });
    },
  );
  const start = await graph.startDriveUpload("sample.bin", chunk + 1, undefined, signal);
  assert.equal("uploadUrl" in start, false);
  const { uploadId } = start;
  await assert.rejects(graph.uploadDriveChunk(uploadId, chunk, "/w==", signal), /invalid.*chunk/i);
  const first = Buffer.alloc(chunk).toString("base64");
  assert.equal((await graph.uploadDriveChunk(uploadId, 0, first, signal)).completed, false);
  assert.equal((await graph.getDriveUploadStatus(uploadId, signal)).nextOffset, chunk);
  assert.deepEqual(await graph.uploadDriveChunk(uploadId, chunk, "/w==", signal), {
    id: "file",
    name: "sample.bin",
    completed: true,
  });
  await assert.rejects(graph.getDriveUploadStatus(uploadId, signal), /unavailable/);
  assert.equal(puts, 2);
});
