import type { startBackendProcess } from "./backend-process.ts";
import type { createMediaClient } from "./client.ts";
import { MediaError } from "./types.ts";

type Backend = Awaited<ReturnType<typeof startBackendProcess>>;
type Client = ReturnType<typeof createMediaClient>;
type JobCheck = (signal: AbortSignal) => Promise<boolean>;

export const createBackendManager = (
  start: () => Promise<Backend>,
  { idleMs = 5 * 60_000, pollMs = 2_000 } = {},
) => {
  let backend: Backend | undefined;
  let starting: Promise<Backend> | undefined;
  let stopping: Promise<void> | undefined;
  let idleTimer: NodeJS.Timeout | undefined;
  let checkTimer: NodeJS.Timeout | undefined;
  let checking = false;
  let requests = 0;
  const active = new Map<string, JobCheck>();

  const ensure = async () => {
    if (stopping) await stopping;
    if (backend?.alive()) return backend;
    starting ??= start()
      .then((running) => {
        backend = running;
        return running;
      })
      .finally(() => {
        starting = undefined;
      });
    return starting;
  };

  const clearIdle = () => {
    clearTimeout(idleTimer);
    idleTimer = undefined;
  };
  const scheduleIdle = () => {
    if (requests || active.size || idleTimer || !backend) return;
    idleTimer = setTimeout(() => {
      idleTimer = undefined;
      const running = backend;
      backend = undefined;
      if (running)
        stopping = running.stop().finally(() => {
          stopping = undefined;
        });
    }, idleMs).unref();
  };

  const use = async <T>(signal: AbortSignal, call: (client: Client) => Promise<T>) => {
    if (signal.aborted)
      throw new MediaError(
        "The operation was cancelled before dispatch.",
        "request_cancelled",
        "connect",
      );
    clearIdle();
    requests++;
    try {
      const running = await ensure().catch((error: unknown) => {
        throw new MediaError(
          error instanceof MediaError ? error.message : "Could not start the media backend.",
          "backend_start_failed",
          "connect",
        );
      });
      if (signal.aborted)
        throw new MediaError(
          "The operation was cancelled before dispatch.",
          "request_cancelled",
          "connect",
        );
      return await call(running.client);
    } finally {
      requests--;
      scheduleIdle();
    }
  };

  const scheduleCheck = () => {
    if (!active.size || checkTimer || checking) return;
    checkTimer = setTimeout(() => {
      checkTimer = undefined;
      checking = true;
      void Promise.all(
        [...active].map(async ([id, check]) => {
          try {
            if (await check(AbortSignal.timeout(45_000))) active.delete(id);
          } catch {
            // A transient poll failure must not discard a job or stop its backend.
          }
        }),
      ).finally(() => {
        checking = false;
        scheduleCheck();
        scheduleIdle();
      });
    }, pollMs).unref();
  };

  const track = (id: string, check: JobCheck) => {
    clearIdle();
    active.set(id, check);
    scheduleCheck();
  };

  const client: Client = {
    // After dispatch, keep the short submission request alive to retain its job ID.
    submit: (kind, data, signal) =>
      use(signal, (current) => current.submit(kind, data, AbortSignal.timeout(45_000))),
    status: (kind, id, signal) => use(signal, (current) => current.status(kind, id, signal)),
    watch: (kind, id, signal, update) =>
      use(signal, (current) => current.watch(kind, id, signal, update)),
    cancel: (kind, id, signal) => use(signal, (current) => current.cancel(kind, id, signal)),
    check: (kind, directory, signal) =>
      use(signal, (current) => current.check(kind, directory, signal)),
    pdf: (data, signal) => use(signal, (current) => current.pdf(data, signal)),
  };
  return { client, track };
};
