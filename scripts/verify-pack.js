import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const dir = await mkdtemp(join(tmpdir(), "loop-mcp-install-"));
const tarball = resolve(process.argv[2]);
try {
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  execFileSync(npm, ["install", "--ignore-scripts", "--no-audit", "--no-fund", tarball], {
    cwd: dir,
    shell: process.platform === "win32",
    stdio: "inherit",
  });
  const cli = join(dir, "node_modules", "@loop-harness", "mcp", "src", "cli.js");
  const client = new Client({ name: "pack-verifier", version: "1" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [cli],
    env: { DEEPSEEK_API_KEY: "test-key" },
  });
  try {
    await client.connect(transport);
    assert.equal((await client.listTools()).tools.length, 5);
  } finally {
    await client.close();
  }
} finally {
  await rm(dir, { recursive: true, force: true });
}
