import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("./cli.ts", import.meta.url));
const run = (option: string, env: NodeJS.ProcessEnv = {}) =>
  spawnSync(process.execPath, [cli, option], {
    encoding: "utf8",
    env: { ...process.env, GRAPH_CLIENT_ID: "", ...env },
    timeout: 10_000,
  });

test("Graph logout requires an explicit client ID and is documented in help", () => {
  const help = run("--help");
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--logout/);
  const invalid = run("--logout");
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /GRAPH_CLIENT_ID/);
});

test("logout reports unavailable storage without printing local paths or starting STDIO", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "graph-cli-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "invalid-home");
  await writeFile(file, "");
  const result = run("--logout", {
    HOME: file,
    USERPROFILE: file,
    GRAPH_CLIENT_ID: "00000000-0000-0000-0000-000000000000",
  });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /Unable to clear the local Microsoft sign-in/);
  assert.doesNotMatch(result.stderr, /invalid-home/);
});
