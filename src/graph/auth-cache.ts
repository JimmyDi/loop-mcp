import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { IPersistence, IPersistenceConfiguration } from "@azure/msal-node-extensions";
import { lock } from "proper-lockfile";

type Store = Pick<IPersistence, "load" | "save" | "delete">;
type OpenStore = (config: IPersistenceConfiguration) => Promise<Store>;

const openSecureStore: OpenStore = async (config) => {
  // Native bindings are optional. Discovery and the other MCP servers never load them.
  const { PersistenceCreator } = await import("@azure/msal-node-extensions");
  return PersistenceCreator.createPersistence(config);
};

export const createGraphCache = (
  clientId: string,
  directory = join(homedir(), ".loop-mcp", "graph"),
  openStore: OpenStore = openSecureStore,
) => {
  const accountName = clientId.toLowerCase();
  const cachePath = join(directory, `${accountName}.cache`);
  let store: Store | undefined;
  let memoryOnly = false;
  let memory: string | null = null;

  // Keep renewal and account validation inside the same lock as the eventual save.
  // A logout or another server must never race a refresh and resurrect an old session.
  const exclusive = async <T>(run: (lease: AbortSignal) => Promise<T>) => {
    const lease = new AbortController();
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const release = await lock(cachePath, {
      realpath: false,
      onCompromised: () => lease.abort(),
      retries: { retries: 60, minTimeout: 100, maxTimeout: 250 },
    });
    try {
      return await run(lease.signal);
    } finally {
      if (!lease.signal.aborted) await release();
    }
  };

  const connect = async () => {
    store ??= await openStore({
      cachePath,
      serviceName: "loop-mcp-graph",
      accountName,
      dataProtectionScope: "CurrentUser",
      usePlaintextFileOnLinux: false,
    });
    return store;
  };

  return {
    update: (
      signal: AbortSignal,
      acquire: (saved: string | null) => Promise<{ token: string; cache: string }>,
    ) =>
      exclusive(async (lease) => {
        const active = AbortSignal.any([signal, lease]);
        active.throwIfAborted();
        if (!memoryOnly) {
          try {
            await connect();
          } catch {
            memoryOnly = true;
            console.error(
              "Secure Graph storage unavailable. Sign-in will last only for this process.",
            );
          }
        }
        const saved = store ? await store.load() : memory;
        active.throwIfAborted();
        const { token, cache } = await acquire(saved);
        active.throwIfAborted();
        if (store) {
          if (cache !== saved) await store.save(cache);
        } else {
          memory = cache;
        }
        return token;
      }),
    logout: () =>
      exclusive(async (lease) => {
        const secure = await connect();
        lease.throwIfAborted();
        await secure.delete();
        memory = null;
      }),
  };
};
