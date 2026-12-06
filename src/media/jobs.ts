import { setTimeout as delay } from "node:timers/promises";
import type { createBackendManager } from "./backend-manager.ts";
import type { createMediaClient } from "./client.ts";
import type { createMediaFiles } from "./files.ts";
import {
  isTerminalJob,
  type JobKind,
  type JobRecord,
  type JobStatus,
  MediaError,
} from "./types.ts";

export const createMediaJobs = (
  backend: ReturnType<typeof createMediaClient>,
  files: Awaited<ReturnType<typeof createMediaFiles>>,
  track?: ReturnType<typeof createBackendManager>["track"],
) => {
  const finish = async (id: string, snapshot: JobStatus) => {
    if (!isTerminalJob(snapshot.status)) return;
    await files.clearInputs(id);
    await files.saveJobStatus(id, snapshot);
  };
  const status = async (id: string, record: JobRecord, signal: AbortSignal) => {
    const stored = await files.readJobStatus(id);
    if (stored) return stored;
    const current = await backend.status(record.kind, record.backendId, signal);
    const snapshot = current ?? {
      job_id: record.backendId,
      status: "not_found" as const,
      files: [],
    };
    await finish(id, snapshot);
    return snapshot;
  };
  const submit = async (
    kind: JobKind,
    input: object,
    key: string | undefined,
    signal: AbortSignal,
    prepare: () => Promise<{ body: object; output: Awaited<ReturnType<typeof files.allocate>> }>,
  ) => {
    const claim = key ? files.idempotency(kind, key, input) : undefined;
    const replay = async (id: string) => {
      if (!(await files.readJob(id))) {
        return {
          jobId: id,
          kind,
          status: "submission_unknown" as const,
          message:
            "The submission is still being recorded or its outcome is unknown. Recheck with the same key. This key will not submit another job.",
        };
      }
      const snapshot = await files.readJobStatus(id);
      return { jobId: id, kind, status: snapshot?.status ?? "queued", reused: true };
    };
    const existing = await claim?.read();
    if (existing) return replay(existing);
    const { output, body } = await prepare();
    const reserved = await claim?.reserve(output.id).catch(async (error: unknown) => {
      await files.abandon(output);
      throw error;
    });
    if (claim && !reserved) {
      await files.abandon(output);
      const winner = await claim.read();
      if (winner) return replay(winner);
      throw new MediaError(
        "The concurrent submission was rejected. Retry the same key.",
        "submission_retry",
        "submit",
      );
    }
    if (signal.aborted) {
      await files.abandon(output);
      await claim?.release();
      signal.throwIfAborted();
    }
    let job: JobStatus;
    try {
      job = await backend.submit(kind, { ...body, output_directory: output.path }, signal);
    } catch (error) {
      if (
        error instanceof MediaError &&
        (error.stage === "connect" ||
          error.stage === "prepare" ||
          (error.status && [400, 401, 403, 404, 413].includes(error.status)))
      ) {
        await files.abandon(output);
        await claim?.release();
      } else if (claim) {
        return replay(output.id);
      }
      throw error;
    }
    const record = { kind, backendId: job.job_id, outputDirectory: output.outputDirectory };
    await files.saveJob(output.id, record);
    if (isTerminalJob(job.status)) {
      await finish(output.id, job);
    } else {
      track?.(output.id, async (pollSignal) => {
        const snapshot = await status(output.id, record, pollSignal);
        return isTerminalJob(snapshot.status);
      });
    }
    return { jobId: output.id, kind, status: job.status };
  };
  const wait = async (id: string, record: JobRecord, waitMs: number, signal: AbortSignal) => {
    const stored = await files.readJobStatus(id);
    if (stored) return stored;
    let latest: JobStatus = { job_id: record.backendId, status: "queued", files: [] };
    const timeout = AbortSignal.timeout(waitMs);
    const waiting = AbortSignal.any([timeout, signal]);
    try {
      await backend.watch(record.kind, record.backendId, waiting, (snapshot) => {
        latest = snapshot;
      });
    } catch {
      // Older external backends and interrupted streams fall back to timed status reads.
      try {
        while (!waiting.aborted) {
          latest = await status(id, record, waiting);
          if (isTerminalJob(latest.status)) return latest;
          await delay(2000, undefined, { signal: waiting });
        }
      } catch (error) {
        signal.throwIfAborted();
        if (!timeout.aborted) throw error;
      }
    }
    signal.throwIfAborted();
    if (isTerminalJob(latest.status)) {
      await finish(id, latest);
      return latest;
    }
    return (await files.readJobStatus(id)) ?? latest;
  };
  return { finish, status, submit, wait };
};
