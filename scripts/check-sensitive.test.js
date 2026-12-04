import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { highRiskPath, inspectContent, publicCommitEmail, safePath } from "./sensitive-content.js";

const privatePath = ["", "Users", "account-for-demo", "work"].join("/");
const privateEmail = ["fixture", "local.syntheticfixture"].join("@");
const noreply = "12345+example[bot]@users.noreply.github.com";

const png = (type) => {
  const chunk = (id) => Buffer.concat([Buffer.alloc(4), Buffer.from(id), Buffer.alloc(4)]);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk(type),
    chunk("IEND"),
  ]);
};

const webp = (type) => {
  const data = Buffer.alloc(20);
  data.write("RIFF", 0);
  data.writeUInt32LE(12, 4);
  data.write(`WEBP${type}`, 8);
  return data;
};

test("checks local paths, private email candidates and risky paths without logging values", () => {
  const content = Buffer.from(
    [privatePath, privateEmail, "demo@example.com", "/home/example/dir"].join("\n"),
  );
  assert.deepEqual(inspectContent("doc.md", content), [
    "home path at doc.md:1",
    "email at doc.md:2",
  ]);
  assert.deepEqual(inspectContent("doc.md", content, Buffer.from(privatePath)), [
    "email at doc.md:2",
  ]);
  const windowsPath = ["C:", "Users", "account-for-demo", "work"].join("\\");
  assert.deepEqual(inspectContent("doc.md", Buffer.from(JSON.stringify(windowsPath))), [
    "home path at doc.md:1",
  ]);
  assert.equal(safePath(`assets/${privateEmail}.png`), "[redacted path]");
  for (const path of [
    ".loop/session.jsonl",
    "dir/.env.local",
    "db.sqlite-wal",
    "local.log",
    "package.tgz",
    ".DS_Store",
  ]) {
    assert.equal(highRiskPath(path), true);
  }
  assert.equal(highRiskPath("dir/.env.example"), false);
  assert.equal(publicCommitEmail(noreply), true);
  assert.equal(publicCommitEmail("noreply@github.com"), true);
  assert.equal(publicCommitEmail("demo@example.com"), false);
});

test("detects PNG text and EXIF, JPEG APP1 and WebP XMP metadata", () => {
  assert.deepEqual(inspectContent("clean.png", png("IDAT")), []);
  assert.deepEqual(inspectContent("clean.webp", webp("VP8 ")), []);
  assert.deepEqual(inspectContent("image.png", png("iTXt")), ["Image metadata at image.png"]);
  assert.deepEqual(inspectContent("image.png", png("eXIf")), ["Image metadata at image.png"]);
  assert.deepEqual(inspectContent("image.webp", webp("XMP ")), ["Image metadata at image.webp"]);
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0, 3, 0, 0xff, 0xd9]);
  assert.deepEqual(inspectContent("image.jpg", jpeg), ["Image metadata at image.jpg"]);
  assert.deepEqual(inspectContent("image.png", Buffer.alloc(0)), [
    "Unverifiable image at image.png",
  ]);
});

const fixture = (t) => {
  const sandbox = mkdtempSync(join(tmpdir(), "mcp-audit-fixture-"));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const repo = join(sandbox, "repo");
  const bin = join(sandbox, "bin");
  mkdirSync(repo);
  mkdirSync(bin);
  const scanner = join(bin, "gitleaks");
  const writeScanner = (commands) => {
    // The stdin subcommand reads the complete input before it exits.
    const readInput = 'if [ "$1" = stdin ]; then cat >/dev/null; fi';
    writeFileSync(scanner, ["#!/bin/sh", readInput, commands, ""].join("\n"), { mode: 0o755 });
  };
  writeScanner("exit 0");
  for (const name of [
    "check-sensitive.js",
    "sensitive-content.js",
    "sensitive-history.js",
    "sensitive-image.js",
    "sensitive-secrets.js",
  ]) {
    cpSync(fileURLToPath(new URL(name, import.meta.url)), join(repo, "scripts", name));
  }
  writeFileSync(join(repo, "package.json"), '{"type":"module"}');
  const env = {
    PATH: bin + delimiter + process.env.PATH,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_AUTHOR_NAME: "example",
    GIT_AUTHOR_EMAIL: noreply,
    GIT_COMMITTER_NAME: "example",
    GIT_COMMITTER_EMAIL: noreply,
  };
  const git = (...args) => {
    const result = spawnSync("git", args, { cwd: repo, env, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git("init", "-b", "master");
  git("add", ".");
  git("commit", "-m", "baseline");
  const base = git("rev-parse", "HEAD");
  const save = (path, text) => writeFileSync(join(repo, path), text);
  const commit = (subject) => {
    git("add", "-A");
    git("commit", "-m", subject);
  };
  const run = (args, input) =>
    spawnSync(process.execPath, ["scripts/check-sensitive.js", ...args], {
      cwd: repo,
      env,
      input,
      encoding: "utf8",
    });
  return { base, commit, env, git, repo, run, sandbox, save, writeScanner };
};

test("scans intermediate commits and both identities, but permits deleting a baseline file", {
  skip: process.platform === "win32",
}, (t) => {
  const { base, commit, env, repo, run, save } = fixture(t);
  save(".env.local", "DEMO=placeholder");
  commit("pre-existing local file");
  rmSync(join(repo, ".env.local"));
  commit("remove local file");
  assert.equal(run(["--range", "HEAD~1", "HEAD"]).status, 0);
  assert.equal(run(["--range", base, "HEAD"]).status, 1);
  env.GIT_AUTHOR_EMAIL = privateEmail;
  env.GIT_COMMITTER_EMAIL = privateEmail;
  save("doc.md", privatePath);
  commit("test identity and paths");
  const result = run(["--range", "HEAD~1", "HEAD"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Author email.*\nCommitter email/);
  assert.match(result.stderr, /home path at doc\.md:1/);
  assert.equal(result.stderr.includes(privatePath), false);
  assert.equal(result.stderr.includes(privateEmail), false);
});

test("scans a new push ref relative to the receiving remote and suppresses scanner output", {
  skip: process.platform === "win32",
}, (t) => {
  const { base, commit, git, run, sandbox, save, writeScanner } = fixture(t);
  const remote = join(sandbox, "remote.git");
  git("init", "--bare", remote);
  git("push", remote, `${base}:refs/heads/master`);
  save("doc.md", "synthetic example");
  commit("new topic");
  const head = git("rev-parse", "HEAD");
  const input = `refs/heads/master ${head} refs/heads/topic ${"0".repeat(40)}\n`;
  const args = ["--pre-push", remote, remote];
  const result = run(args, input);
  assert.equal(result.status, 0, result.stderr);
  writeScanner("echo RAW-FINDING >&2\nexit 3");
  const flagged = run(args, input);
  assert.equal(flagged.status, 1);
  assert.match(flagged.stderr, /Gitleaks flagged the outgoing commit range/);
  assert.doesNotMatch(flagged.stderr, /RAW-FINDING/);
  writeScanner("exit 127");
  const missing = run(args, input);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /Gitleaks unavailable/);
});
