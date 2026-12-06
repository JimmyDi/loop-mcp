import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { z } from "zod";
import { createBackendManager } from "./backend-manager.ts";
import { createMediaFiles } from "./files.ts";
import { createMediaServer } from "./server.ts";

const until = async (condition: () => boolean) => {
  const deadline = Date.now() + 3_000;
  while (!condition()) {
    assert.ok(Date.now() < deadline, "Timed out waiting for the backend state");
    await setTimeout(10);
  }
};

const response = z.object({ jobId: z.uuidv4(), status: z.string() });

test("starts lazily, keeps queued jobs alive and restores results after shutdown", async () => {
  const directory = await mkdtemp(join(tmpdir(), "mcp-managed-media-"));
  const files = await createMediaFiles(directory);
  let starts = 0;
  let stops = 0;
  let attempts = 0;
  let complete = false;
  const manager = createBackendManager(
    async () => {
      starts++;
      await setTimeout(10);
      let alive = true;
      const jobs = new Map<string, string>();
      return {
        alive: () => alive,
        stop: async () => {
          alive = false;
          stops++;
        },
        client: {
          submit: async (_kind, body) => {
            const { output_directory } = z.object({ output_directory: z.string() }).parse(body);
            const id = String(jobs.size + 1);
            jobs.set(id, output_directory);
            return { job_id: id, status: "queued", files: [] };
          },
          status: async (_kind, id) => {
            const path = jobs.get(id);
            if (!path) return undefined;
            if (++attempts === 1) throw new Error("transient fixture failure");
            if (!complete) return { job_id: id, status: "running", files: [] };
            await writeFile(join(path, "image.png"), "image");
            return { job_id: id, status: "succeeded", files: [{ path: "image.png" }] };
          },
          watch: async () => {
            throw new Error("Unexpected event stream");
          },
          cancel: async () => false as const,
          check: async () => ({ ok: true }),
          pdf: async () => ({ files: [] }),
        },
      };
    },
    { idleMs: 30, pollMs: 10 },
  );
  const connect = async () => {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createMediaServer(manager.client, files, true, manager.track);
    const client = new Client({ name: "media-lifecycle-test", version: "1" });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    return client;
  };
  const client = await connect();
  try {
    const names = (await client.listTools()).tools.map((tool) => tool.name);
    for (const name of ["check_media_ready", "cancel_media_job", "submit_vocabulary_quiz_pdf"]) {
      assert.ok(names.includes(name));
    }
    assert.equal(starts, 0);
    const jobs = await Promise.all(
      ["one", "two"].map(async (prompt) =>
        response.parse(
          (await client.callTool({ name: "generate_image", arguments: { prompt } }))
            .structuredContent,
        ),
      ),
    );
    assert.equal(starts, 1);
    await until(() => attempts >= 3);
    await setTimeout(40);
    assert.equal(stops, 0);
    complete = true;
    await until(() => stops === 1);
    await client.close();
    const freshClient = await connect();
    try {
      for (const { jobId } of jobs) {
        const result = await freshClient.callTool({ name: "get_media_job", arguments: { jobId } });
        assert.equal(response.parse(result.structuredContent).status, "succeeded");
      }
      assert.equal(starts, 1);
      await freshClient.callTool({ name: "generate_image", arguments: { prompt: "three" } });
      assert.equal(starts, 2);
      await until(() => stops === 2);
    } finally {
      await freshClient.close();
    }
  } finally {
    await client.close();
    await rm(directory, { recursive: true, force: true });
  }
});
