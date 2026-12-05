import { z } from "zod";

export const jobId = z.uuidv4();
const fileNamePattern =
  /^(?:image(?:-[1-9][0-9]*)?\.png|speech\.mp3|video\.mp4|quiz\.pdf)$(?![\s\S])/;
export const fileName = z.string().max(80).regex(fileNamePattern);
export const fileId = z
  .string()
  .max(120)
  .refine((value) => {
    const [id, name, extra] = value.split("/");
    return extra === undefined && jobId.safeParse(id).success && fileName.safeParse(name).success;
  }, "Use a fileId returned by a Media tool.");

export const jobKind = z.enum(["image", "speech", "video"]);
export type JobKind = z.infer<typeof jobKind>;

export const backendFile = z.object({ path: fileName });
export const backendJobId = z.string().regex(/^[A-Za-z0-9_-]{1,100}$(?![\s\S])/);
export const jobRecord = z.object({
  kind: jobKind,
  backendId: backendJobId,
  outputDirectory: z.string().optional(),
});
export type JobRecord = z.infer<typeof jobRecord>;

export const jobStatus = z.object({
  job_id: backendJobId,
  status: z.enum(["queued", "running", "succeeded", "failed", "cancelled", "not_found"]),
  files: z.array(backendFile).max(64).default([]),
  duration_seconds: z.number().optional(),
  out_time_seconds: z.number().optional(),
  sentence_timings: z
    .array(
      z.object({
        startSeconds: z.number(),
        endSeconds: z.number(),
        durationSeconds: z.number(),
        text: z.string(),
      }),
    )
    .optional(),
});

export type JobStatus = z.infer<typeof jobStatus>;

export const isTerminalJob = (status: JobStatus["status"]) =>
  status !== "queued" && status !== "running";

export class MediaError extends Error {}
