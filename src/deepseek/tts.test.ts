import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import WebSocket, { WebSocketServer } from "ws";
import { synthesize } from "./tts.ts";

import type { ConnectTts } from "./types.ts";

test("streams WebSocket PCM to a complete WAV and discards an interrupted file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "loop-mcp-test-"));
  const upstream = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await once(upstream, "listening");
  let interrupt = false;
  const text = "😀".repeat(1025);
  let chunks: string[] = [];
  upstream.on("connection", (socket, req) => {
    assert.equal(req.headers.authorization, "Bearer test-key");
    assert.match(req.url ?? "", /format=pcm/);
    chunks = [];
    socket.on("message", (data) => {
      const message = JSON.parse(data.toString());
      if (message.event === "text") {
        chunks.push(message.text);
        return;
      }
      assert.equal(message.event, "finish_text");
      socket.send(Buffer.from([0, 0, 1, 0]));
      if (interrupt) socket.close();
      else socket.send(JSON.stringify({ event: "finish", code: "success" }));
    });
  });
  const address = upstream.address();
  assert.ok(address && typeof address !== "string");
  const connect: ConnectTts = (url, options) =>
    new WebSocket(`ws://127.0.0.1:${address.port}/${url.search}`, options);
  const target = join(dir, "audio.wav");
  try {
    await synthesize({ text, output_path: target }, "test-key", AbortSignal.timeout(2000), connect);
    const wav = await readFile(target);
    assert.equal(chunks.length, 2);
    assert.equal(chunks.join(""), text);
    assert.equal(wav.toString("ascii", 0, 4), "RIFF");
    assert.equal(wav.readUInt32LE(40), 4);
    assert.deepEqual(wav.subarray(44), Buffer.from([0, 0, 1, 0]));
    interrupt = true;
    await assert.rejects(
      synthesize(
        { text, output_path: join(dir, "incomplete.wav") },
        "test-key",
        AbortSignal.timeout(2000),
        connect,
      ),
      /disconnected/,
    );
    assert.deepEqual(await readdir(dir), ["audio.wav"]);
  } finally {
    for (const socket of upstream.clients) socket.terminate();
    upstream.close();
    await rm(dir, { recursive: true, force: true });
  }
});
