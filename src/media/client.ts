import { z } from "zod";
import { readJobEvents } from "./job-events.ts";
import type { JobKind, JobStatus } from "./types.ts";
import { backendFile, jobStatus, MediaError } from "./types.ts";

const jobRoutes = {
  image: { submit: "/v1/image/jobs", status: "/v1/image/jobs" },
  speech: { submit: "/v1/tts/jobs", status: "/v1/tts/jobs" },
  pdf: { submit: "/v1/video/vocabulary-quiz/pdf-jobs", status: "/v1/video/jobs" },
  video: { submit: "/v1/video/template-jobs", status: "/v1/video/jobs" },
} satisfies Record<JobKind, { submit: string; status: string }>;

const imageFailureCode = z.enum([
  "image_workflow_missing",
  "image_workflow_invalid",
  "image_inventory_unavailable",
  "image_models_missing",
]);
const imageHealth = z.object({
  ok: z.boolean(),
  code: imageFailureCode.optional().catch(undefined),
  missing_models: z
    .array(
      z.enum([
        "COMFYUI_CHECKPOINT",
        "COMFYUI_FLUX_DIFFUSION_MODEL",
        "COMFYUI_FLUX_CLIP_L",
        "COMFYUI_FLUX_T5XXL",
        "COMFYUI_FLUX_VAE",
      ]),
    )
    .max(5)
    .optional()
    .catch(undefined),
});
const imageFailureMessages = {
  image_workflow_missing: "The selected ComfyUI workflow is missing.",
  image_workflow_invalid: "The selected ComfyUI workflow is unreadable or invalid.",
  image_inventory_unavailable: "Could not query the ComfyUI model inventory.",
  image_models_missing: "The configured models are missing from ComfyUI.",
};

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
  const request = async (
    path: string,
    signal: AbortSignal,
    {
      method = "GET",
      data,
      accept = [],
      health = false,
    }: { method?: string; data?: object; accept?: number[]; health?: boolean } = {},
  ) => {
    let response: Response;
    const deadline = AbortSignal.timeout(45_000);
    try {
      response = await fetch(new URL(path, base), {
        method,
        headers: {
          ...(token ? { authorization: ["Bearer", token].join(" ") } : {}),
          ...(data ? { "content-type": "application/json" } : {}),
        },
        body: data ? JSON.stringify(data) : undefined,
        redirect: "error",
        signal: AbortSignal.any([signal, deadline]),
      });
    } catch {
      if (deadline.aborted || (signal.aborted && signal.reason?.name === "TimeoutError")) {
        throw new MediaError(
          "The media backend did not reply before the deadline.",
          "backend_timeout",
        );
      }
      signal.throwIfAborted();
      throw new MediaError("Could not reach the media backend.", "backend_unreachable");
    }
    if (accept.includes(response.status)) {
      await response.body?.cancel();
      return undefined;
    }
    if (!response.ok && response.status !== 503) {
      await response.body?.cancel();
      throw new MediaError(
        response.status === 400
          ? "The backend rejected the request. Check the inputs and output directory."
          : "The media backend rejected the request.",
        response.status === 400
          ? "invalid_request"
          : response.status === 401
            ? "backend_unauthorized"
            : "backend_request_failed",
        "request",
        response.status,
      );
    }
    if (!response.ok && !health) {
      if (path === jobRoutes.image.submit && method === "POST") {
        const details = z
          .object({ error: z.object({ code: imageFailureCode }) })
          .safeParse(await response.json().catch(() => undefined));
        if (details.success) {
          const { code } = details.data.error;
          throw new MediaError(imageFailureMessages[code], code, "prepare", response.status);
        }
      } else {
        await response.body?.cancel();
      }
      throw new MediaError(
        "The media backend or an upstream dependency is unavailable.",
        "backend_unavailable",
        "request",
        response.status,
      );
    }
    const result: unknown = await response.json();
    return result;
  };
  return {
    submit: async (kind: JobKind, data: object, signal: AbortSignal) =>
      jobStatus.parse(await request(jobRoutes[kind].submit, signal, { method: "POST", data })),
    status: async (kind: JobKind, id: string, signal: AbortSignal) => {
      const result = await request([jobRoutes[kind].status, id].join("/"), signal, {
        accept: [404],
      });
      if (result === undefined) return undefined;
      const parsed = jobStatus.parse(result);
      if (parsed.job_id !== id) throw new MediaError("Media backend returned a different job ID.");
      return parsed;
    },
    watch: async (
      kind: JobKind,
      id: string,
      signal: AbortSignal,
      update: (job: JobStatus) => void,
    ) => {
      const response = await fetch(
        new URL([jobRoutes[kind].status, id, "events"].join("/"), base),
        {
          headers: {
            accept: "text/event-stream",
            ...(token ? { authorization: ["Bearer", token].join(" ") } : {}),
          },
          redirect: "error",
          signal,
        },
      );
      await readJobEvents(response, id, update);
    },
    cancel: async (kind: JobKind, id: string, signal: AbortSignal) => {
      const result = await request([jobRoutes[kind].status, id].join("/"), signal, {
        method: "DELETE",
        accept: [409],
      });
      if (result === undefined) return false;
      const parsed = z
        .object({ job_id: z.literal(id), status: z.enum(["cancelled", "cancelling"]) })
        .parse(result);
      return parsed.status;
    },
    check: async (kind: JobKind | "output", directory: string, signal: AbortSignal) => {
      const path = {
        image: "/v1/image/health",
        speech: "/v1/tts/health",
        video: "/v1/video/health",
        pdf: "/v1/video/vocabulary-quiz/pdf/health",
        output: "/health/output",
      }[kind];
      const result = await request(
        path,
        signal,
        kind === "output"
          ? { method: "POST", data: { directory }, health: true }
          : { health: true },
      );
      if (kind === "image") {
        const { ok, code, missing_models } = imageHealth.parse(result);
        return { ok, code, missingModels: missing_models };
      }
      return { ok: z.object({ ok: z.boolean() }).parse(result).ok };
    },
    pdf: async (data: object, signal: AbortSignal) =>
      z
        .object({ files: z.array(backendFile).length(1) })
        .parse(await request("/v1/video/vocabulary-quiz/pdf", signal, { method: "POST", data })),
  };
};
