import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import { verifyPackageContents } from "./package-contents.js";

if (!process.argv[2]) throw new Error("Usage: node scripts/verify-pack.js <tarball>");
const tarball = resolve(process.argv[2]);
await verifyPackageContents(tarball);
const dir = await mkdtemp(join(tmpdir(), "loop-mcp-install-"));
try {
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  execFileSync(npm, ["install", "--ignore-scripts", "--no-audit", "--no-fund", tarball], {
    cwd: dir,
    shell: process.platform === "win32",
    stdio: "inherit",
  });
  const modules = join(dir, "node_modules");
  const installed = join(modules, "@loop-harness", "mcp");
  const { bin, version } = JSON.parse(await readFile(join(installed, "package.json"), "utf8"));
  assert.deepEqual(Object.keys(bin).sort(), [
    "loop-mcp-deepseek",
    "loop-mcp-graph",
    "loop-mcp-media",
  ]);
  for (const command of Object.keys(bin)) {
    await access(join(modules, ".bin", process.platform === "win32" ? `${command}.cmd` : command));
  }
  const cli = join(installed, bin["loop-mcp-deepseek"]);
  const client = new Client({ name: "pack-verifier", version: "1" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [cli],
    env: { DEEPSEEK_API_KEY: "test-key" },
  });
  try {
    await client.connect(transport);
    assert.deepEqual(client.getServerVersion(), { name: "loop-mcp-deepseek", version });
    assert.deepEqual((await client.listTools()).tools.map(({ name }) => name).sort(), [
      "deepseek_asr",
      "deepseek_fetch",
      "deepseek_ocr",
      "deepseek_search",
      "deepseek_tts",
    ]);
  } finally {
    await client.close();
  }

  const graph = new Client({ name: "pack-verifier", version: "1" });
  try {
    await graph.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [join(installed, bin["loop-mcp-graph"])],
        env: { GRAPH_CLIENT_ID: "00000000-0000-0000-0000-000000000000" },
      }),
    );
    assert.deepEqual(graph.getServerVersion(), { name: "loop-mcp-graph", version });
    assert.deepEqual((await graph.listTools()).tools.map(({ name }) => name).sort(), [
      "create_calendar_event",
      "create_mail_draft",
      "create_onedrive_folder",
      "create_onedrive_text_file",
      "delete_calendar_event",
      "delete_mail",
      "delete_onedrive_item",
      "get_mail_body",
      "list_calendar_events",
      "list_onedrive_files",
      "list_recent_mail",
      "rename_onedrive_item",
      "replace_onedrive_text_file",
      "update_calendar_event",
      "update_mail_draft",
    ]);
  } finally {
    await graph.close();
  }

  const mediaCli = join(installed, bin["loop-mcp-media"]);
  const media = new Client({ name: "pack-verifier", version: "1" });
  try {
    await media.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [mediaCli],
        env: {
          LOOP_MCP_MEDIA_URL: "http://127.0.0.1:8080",
          LOOP_MCP_MEDIA_DIRECTORY: join(dir, "media"),
        },
      }),
    );
    assert.deepEqual(media.getServerVersion(), { name: "loop-mcp-media", version });
    assert.deepEqual((await media.listTools()).tools.map(({ name }) => name).sort(), [
      "cancel_media_job",
      "check_media_ready",
      "create_vocabulary_quiz_pdf",
      "create_vocabulary_quiz_video",
      "generate_image",
      "generate_speech",
      "get_media_job",
      "release_media_file",
      "submit_vocabulary_quiz_pdf",
      "wait_media_job",
    ]);
  } finally {
    await media.close();
  }
} finally {
  await rm(dir, { recursive: true, force: true });
}
