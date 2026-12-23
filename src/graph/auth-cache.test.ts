import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createGraphCache } from "./auth-cache.ts";

const signal = new AbortController().signal;
const setup = async (t: TestContext) => {
  const directory = await mkdtemp(join(tmpdir(), "graph-cache-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const storage = new Map<string, string>();
  const writes: string[] = [];
  const start = (id: string) =>
    createGraphCache(id, directory, async (config) => {
      assert.equal(config.usePlaintextFileOnLinux, false);
      assert.equal(config.dataProtectionScope, "CurrentUser");
      assert.equal(config.serviceName, "loop-mcp-graph");
      const key = config.accountName;
      assert.ok(key);
      assert.equal(config.cachePath, join(directory, `${key}.cache`));
      return {
        load: async () => storage.get(key) ?? null,
        save: async (value) => {
          storage.set(key, value);
          writes.push(key);
        },
        delete: async () => storage.delete(key),
      };
    });
  return { directory, storage, start, writes };
};

const acquire = async () => ({ token: "synthetic", cache: "first" });

test("secure cache is lazy, isolated by application and only saves changed state", async (t) => {
  const { start, storage, writes } = await setup(t);
  const first = start("APP");
  const second = start("another");
  assert.equal(await first.update(signal, acquire), "synthetic");
  await start("app").update(signal, async (saved) => {
    assert.equal(saved, "first");
    return acquire();
  });
  await second.update(signal, async (saved) => {
    assert.equal(saved, null);
    return acquire();
  });
  assert.deepEqual(writes, ["app", "another"]);
  await first.logout();
  await first.logout();
  assert.equal(storage.has("app"), false);
  assert.equal(storage.has("another"), true);
});

test("independent servers serialize refresh and logout on the same client lock", async (t) => {
  const { start, storage } = await setup(t);
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const refresh = start("app").update(signal, async () => {
    entered.resolve();
    await resume.promise;
    return acquire();
  });
  await entered.promise;
  const next = start("app").update(signal, async (saved) => {
    assert.equal(saved, "first");
    return { token: "synthetic", cache: "second" };
  });
  await delay(30);
  resume.resolve();
  await Promise.all([refresh, next]);
  assert.equal(storage.get("app"), "second");
  let logout: Promise<void> | undefined;
  const renewal = start("app").update(signal, async () => {
    logout = start("app").logout();
    await delay(30);
    return acquire();
  });
  await renewal;
  await logout;
  assert.equal(storage.size, 0);
});

test("native storage failure warns once and never puts sign-in data in a file", async (t) => {
  const { directory } = await setup(t);
  const warn = t.mock.method(console, "error", () => {});
  const create = () =>
    createGraphCache("app", directory, async () => {
      throw new Error("synthetic native failure");
    });
  const cache = create();
  assert.equal(warn.mock.callCount(), 0);
  await cache.update(signal, acquire);
  await cache.update(signal, async (saved) => {
    assert.equal(saved, "first");
    return acquire();
  });
  assert.equal(warn.mock.callCount(), 1);
  assert.doesNotMatch(JSON.stringify(warn.mock.calls[0].arguments), /synthetic/);
  await create().update(signal, async (saved) => {
    assert.equal(saved, null);
    return acquire();
  });
  await assert.rejects(cache.logout(), /native failure/);
  assert.deepEqual(await readdir(directory), []);
});

test("canceled operations and failed reads or writes never downgrade to another account", async (t) => {
  const { start, directory, storage } = await setup(t);
  const controller = new AbortController();
  const cache = start("app");
  await assert.rejects(
    cache.update(controller.signal, async () => {
      controller.abort();
      return acquire();
    }),
    { name: "AbortError" },
  );
  assert.equal(storage.size, 0);
  let failRead = true;
  const broken = createGraphCache("app", directory, async () => ({
    load: async () => {
      if (failRead) throw new Error("read failed");
      return null;
    },
    save: async () => {
      throw new Error("write failed");
    },
    delete: async () => false,
  }));
  await assert.rejects(
    broken.update(signal, async () => assert.fail()),
    /read failed/,
  );
  failRead = false;
  await assert.rejects(broken.update(signal, acquire), /write failed/);
  assert.deepEqual(await readdir(directory), []);
});
