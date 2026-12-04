import { z } from "zod";
import type { JobKind } from "./types.ts";
import { backendFile, jobStatus, MediaError } from "./types.ts";

const jobRoutes = {
  image: { submit: "/v1/image/jobs", status: "/v1/image/jobs" },
  speech: { submit: "/v1/tts/jobs", status: "/v1/tts/jobs" },
  video: { submit: "/v1/video/template-jobs", status: "/v1/video/jobs" },
} satisfies Record<JobKind, { submit: string; status: string }>;

export const createMediaClient = (endpoint: string, token?: string) => {
  const base = URL.parse(endpoint);
  if (
    !base ||
    !["http:", "https:"].includes(base.protocol) ||
    base.username ||
    base.password ||
    base.pathname !== "/" ||
    base.search ||
    base.hash
  ) {
    throw new Error("LOOP_MCP_MEDIA_URL must be an HTTP(S) origin without credentials or a path.");
  }
  const request = async (path: string, signal: AbortSignal, data?: object) => {
    let response: Response;
    try {
      response = await fetch(new URL(path, base), {
        method: data ? "POST" : "GET",
        headers: {
          ...(token ? { authorization: ["Bearer", token].join(" ") } : {}),
          ...(data ? { "content-type": "application/json" } : {}),
        },
        body: data ? JSON.stringify(data) : undefined,
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(45_000)]),
      });
    } catch (error) {
      signal.throwIfAborted();
      throw new MediaError("Could not reach the media backend.", { cause: error });
    }
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 404 && !data) return undefined;
      throw new MediaError(["Media backend returned HTTP", response.status].join(" "));
    }
    const result: unknown = await response.json();
    return result;
  };
  return {
    submit: async (kind: JobKind, data: object, signal: AbortSignal) =>
      jobStatus.parse(await request(jobRoutes[kind].submit, signal, data)),
    status: async (kind: JobKind, id: string, signal: AbortSignal) => {
      const result = await request([jobRoutes[kind].status, id].join("/"), signal);
      if (result === undefined) return undefined;
      const parsed = jobStatus.parse(result);
      if (parsed.job_id !== id) throw new MediaError("Media backend returned a different job ID.");
      return parsed;
    },
    pdf: async (data: object, signal: AbortSignal) =>
      z
        .object({ files: z.array(backendFile).length(1) })
        .parse(await request("/v1/video/vocabulary-quiz/pdf", signal, data)),
  };
};
