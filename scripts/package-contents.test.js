import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { create } from "tar";
import { backendFiles, verifyPackageContents } from "./package-contents.js";

const distribution = [
  ...backendFiles,
  "package.json",
  "README.md",
  "LICENSE",
  "dist/deepseek/cli.js",
  "dist/deepseek/client.js",
  "dist/deepseek/files.js",
  "dist/deepseek/server.js",
  "dist/deepseek/tts.js",
  "dist/deepseek/types.js",
  "dist/graph/auth.js",
  "dist/graph/auth-cache.js",
  "dist/graph/browser.js",
  "dist/graph/calendar-options.js",
  "dist/graph/calendar.js",
  "dist/graph/cli.js",
  "dist/graph/client.js",
  "dist/graph/contacts.js",
  "dist/graph/excel.js",
  "dist/graph/mail-attachments.js",
  "dist/graph/mail.js",
  "dist/graph/mailbox.js",
  "dist/graph/onedrive-management.js",
  "dist/graph/onedrive-transfer.js",
  "dist/graph/onedrive.js",
  "dist/graph/onenote.js",
  "dist/graph/paging.js",
  "dist/graph/request.js",
  "dist/graph/schemas.js",
  "dist/graph/server.js",
  "dist/graph/todo.js",
  "dist/graph/tool-result.js",
  "dist/media/backend-manager.js",
  "dist/media/backend-process.js",
  "dist/media/cli.js",
  "dist/media/client.js",
  "dist/media/files.js",
  "dist/media/idempotency.js",
  "dist/media/job-events.js",
  "dist/media/jobs.js",
  "dist/media/schemas.js",
  "dist/media/server.js",
  "dist/media/shared-paths.js",
  "dist/media/types.js",
  "dist/shared/cli.js",
  "dist/shared/http.js",
  "dist/shared/types.js",
];

const fixture = async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "mcp-pack-fixture-"));
  t.after(() => rm(cwd, { force: true, recursive: true }));
  const file = join(cwd, "fixture.tgz");
  const write = async (name, text) => {
    const path = join(cwd, name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text);
  };
  for (const name of distribution) await write(name, "Synthetic fixture\n");
  const pack = async (paths = distribution) => {
    await create({ cwd, file, gzip: true, prefix: "package/" }, paths);
    return file;
  };
  return { cwd, pack, write };
};

test("accepts the compiled distribution and a corresponding declaration", async (t) => {
  const { pack, write } = await fixture(t);
  const declaration = "dist/deepseek/cli.d.ts";
  await write(declaration, "export {};\n");
  await verifyPackageContents(await pack([...distribution, declaration]));
});

test("rejects unexpected, duplicate and missing entries", async (t) => {
  const { pack, write } = await fixture(t);
  for (const extra of [
    "src/media-backend/.venv/bin/python",
    "src/media-backend/media_backend/__pycache__/cache.pyc",
    "dist/.env.local",
    "dist/deepseek/cli.test.js",
    "dist/media/fixture.js",
    "dist/deepseek/cli.js.map",
  ]) {
    await write(extra, "Synthetic fixture\n");
    await assert.rejects(
      verifyPackageContents(await pack([...distribution, extra])),
      /Unexpected entry/,
    );
  }
  await assert.rejects(
    verifyPackageContents(await pack([...distribution, distribution[0]])),
    /Duplicate package entry/,
  );
  await assert.rejects(
    verifyPackageContents(await pack(distribution.slice(1))),
    /Required package file is missing/,
  );
});

test("rejects source-map directives and embedded contents in compiled files and declarations", async (t) => {
  const { pack, write } = await fixture(t);
  const cli = "dist/deepseek/cli.js";
  for (const text of ["//# sourceMappingURL=cli.js.map", "/*# sourceURL=fixture.js */"]) {
    await write(cli, text);
    await assert.rejects(verifyPackageContents(await pack()), /Source map or source-location data/);
  }
  await write(cli, "export {};\n");
  const declaration = "dist/deepseek/cli.d.ts";
  await write(declaration, '{"sourcesContent":["fixture"]}');
  await assert.rejects(
    verifyPackageContents(await pack([...distribution, declaration])),
    /Source map or source-location data/,
  );
});

test("rejects symlinks even when their paths are allowed", {
  skip: process.platform === "win32",
}, async (t) => {
  const { cwd, pack } = await fixture(t);
  const cli = "dist/deepseek/cli.js";
  await rm(join(cwd, cli));
  await symlink("client.js", join(cwd, cli));
  await assert.rejects(verifyPackageContents(await pack()), /Unexpected entry/);
});
