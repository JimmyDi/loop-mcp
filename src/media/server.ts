import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { createBackendManager } from "./backend-manager.ts";
import type { createMediaClient } from "./client.ts";
import type { createMediaFiles } from "./files.ts";
import { createMediaJobs } from "./jobs.ts";
import type { QuizInput } from "./schemas.ts";
import { idempotencyKey, imageInput, outputDirectory, quizInput, speechInput } from "./schemas.ts";
import type { JobRecord, JobStatus } from "./types.ts";
import { fileId, isTerminalJob, jobId, MediaError } from "./types.ts";

const metadata: { version: string } = JSON.parse(
  readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
);

const maxWaitMs = 30 * 60_000;
const waitMs = z
  .number()
  .int()
  .min(1)
  .max(maxWaitMs)
  .optional()
  .describe("Wait budget in milliseconds, up to 30 minutes. Set the caller timeout higher.");

const runTool = async (
  execute: () => Promise<Record<string, unknown>>,
): Promise<CallToolResult> => {
  try {
    const result = await execute();
    const json = JSON.stringify(result);
    return { structuredContent: result, content: [{ type: "text", text: json }] };
  } catch (error) {
    const failure =
      error instanceof MediaError
        ? error
        : new MediaError("Media operation failed.", "internal_error");
    const result = {
      error: { code: failure.code, stage: failure.stage, message: failure.message },
    };
    return {
      isError: true,
      structuredContent: result,
      content: [{ type: "text", text: JSON.stringify(result) }],
    };
  }
};

export const createMediaServer = (
  backend: ReturnType<typeof createMediaClient>,
  files: Awaited<ReturnType<typeof createMediaFiles>>,
  local: boolean,
  track?: ReturnType<typeof createBackendManager>["track"],
) => {
  const server = new McpServer({ name: "loop-mcp-media", version: metadata.version });
  const { finish, status, submit, wait } = createMediaJobs(backend, files, track);
  const describeJob = async (id: string, { kind, outputDirectory }: JobRecord, job: JobStatus) => {
    if (job.status === "succeeded" && !job.files.length) {
      throw new MediaError("Media backend reported success without any files.");
    }
    return {
      jobId: id,
      kind,
      status: job.status,
      ...(job.status === "failed"
        ? {
            error: {
              code: job.error_code ?? "job_failed",
              stage: job.stage ?? "unknown",
              message: {
                invalid_asset: "A quiz asset could not be decoded.",
                output_unwritable: "The media output could not be written.",
                render_failed: "The quiz renderer failed.",
                generation_failed: "The media provider could not produce the asset.",
                job_failed: "The media backend reported a failed job.",
              }[job.error_code ?? "job_failed"],
            },
          }
        : {}),
      ...(job.cancellation_requested ? { cancellationRequested: true } : {}),
      ...(job.duration_seconds !== undefined ? { durationSeconds: job.duration_seconds } : {}),
      ...(job.out_time_seconds !== undefined ? { renderedSeconds: job.out_time_seconds } : {}),
      ...(job.sentence_timings !== undefined ? { sentenceTimings: job.sentence_timings } : {}),
      files:
        job.status === "succeeded"
          ? await Promise.all(
              job.files.map(({ path }) => files.describeFile(id, path, local, outputDirectory)),
            )
          : [],
    };
  };
  const waitForJob = async (id: string, duration: number, signal: AbortSignal) => {
    const record = await files.readJob(id);
    if (!record) return { jobId: id, status: "not_found" };
    return describeJob(id, record, await wait(id, record, duration, signal));
  };
  const submitAndWait = async (
    duration: number | undefined,
    ...args: Parameters<typeof submit>
  ) => {
    // Include cold startup and submission in the requested wait budget.
    const started = performance.now();
    const result = await submit(...args);
    if (duration === undefined || result.status === "submission_unknown") return result;
    const remaining = Math.floor(duration - (performance.now() - started));
    if (remaining <= 0 && !isTerminalJob(result.status)) return result;
    return waitForJob(result.jobId, Math.max(1, remaining), args[3]);
  };
  const resolveQuestions = async <T>(questions: Promise<T>[]) => {
    const results = await Promise.allSettled(questions);
    return results.map((result) => {
      if (result.status === "rejected") throw result.reason;
      return result.value;
    });
  };
  const quizPayload = async (input: QuizInput, id: string) => ({
    template: "vocabulary_quiz",
    title: input.title,
    width: input.width,
    height: input.height,
    fps: input.fps,
    style: {
      background_color: input.style?.backgroundColor,
      watermark: input.style?.watermark,
    },
    timing: {
      speech_tail_seconds: input.timing?.speechTailSeconds,
      minimum_question_seconds: input.timing?.minimumQuestionSeconds,
      minimum_answer_seconds: input.timing?.minimumAnswerSeconds,
    },
    questions: await resolveQuestions(
      input.questions.map(async (question, index) => ({
        sentence_with_blank: question.sentenceWithBlank,
        answer: question.answer,
        sentence_with_answer: question.sentenceWithAnswer,
        supporting_translation: question.supportingTranslation,
        supporting_translation_answer: question.supportingTranslationAnswer,
        phonetic: question.phonetic,
        question_speech_text: question.questionSpeechText,
        image_presentation: question.imagePresentation,
        image_path: await files.resolveInput(
          {
            id: question.imageFileId,
            path: question.imagePath,
            base64: question.imageBase64,
          },
          id,
          [index, "image.png"].join("-"),
          local,
        ),
        question_audio_path: await files.resolveInput(
          {
            id: question.questionAudioFileId,
            path: question.questionAudioPath,
            base64: question.questionAudioBase64,
          },
          id,
          [index, "questionAudio.mp3"].join("-"),
          local,
        ),
        answer_audio_path: await files.resolveInput(
          {
            id: question.answerAudioFileId,
            path: question.answerAudioPath,
            base64: question.answerAudioBase64,
          },
          id,
          [index, "answerAudio.mp3"].join("-"),
          local,
        ),
      })),
    ),
  });

  const prepareQuiz = async (input: QuizInput) => {
    const output = await files.allocate(input.outputDirectory);
    try {
      return { output, body: await quizPayload(input, output.id) };
    } catch (error) {
      await files.abandon(output);
      throw new MediaError(
        error instanceof MediaError ? error.message : "A quiz asset is missing or unreadable.",
        "invalid_asset",
        "prepare",
      );
    }
  };

  const checks = ["image", "speech", "video", "pdf", "output"] as const;
  const checkFailure = {
    image: "image_unavailable",
    speech: "speech_unavailable",
    video: "ffmpeg_unavailable",
    pdf: "pdf_unavailable",
    output: "output_unwritable",
  } as const;
  server.registerTool(
    "check_media_ready",
    {
      description:
        "Check selected Media dependencies and output access without generating media. Speech only checks local Edge TTS installation.",
      inputSchema: { checks: z.array(z.enum(checks)).min(1).max(5).optional(), outputDirectory },
    },
    ({ checks: requested, outputDirectory: directory }, { signal }) =>
      runTool(async () => {
        const results = await Promise.all(
          [...new Set(requested ?? checks)].map(async (name) => {
            try {
              const parent = name === "output" ? await files.checkOutput(directory) : "";
              const { ok, code, missingModels } = await backend.check(name, parent, signal);
              return {
                name,
                ok,
                ...(ok ? {} : { code: code ?? checkFailure[name] }),
                ...(missingModels?.length ? { missingModels } : {}),
              };
            } catch (error) {
              return {
                name,
                ok: false,
                code: error instanceof MediaError ? error.code : "check_failed",
              };
            }
          }),
        );
        return { ready: results.every((check) => check.ok), checks: results };
      }),
  );

  server.registerTool(
    "generate_image",
    {
      description:
        "Generate a standalone PNG from a prompt with optional dimensions, negative prompt, style and transparency. Pass waitMs to wait for the PNG; use wait_media_job if still running.",
      inputSchema: { ...imageInput, idempotencyKey, waitMs },
    },
    (
      {
        outputDirectory,
        negativePrompt,
        stylePreset,
        transparentBackground,
        idempotencyKey: key,
        waitMs: duration,
        ...input
      },
      { signal },
    ) =>
      runTool(() => {
        const body = {
          ...input,
          negative_prompt: negativePrompt,
          style_preset: stylePreset,
          transparent_background: transparentBackground,
        };
        return submitAndWait(
          duration,
          "image",
          { body, outputDirectory },
          key,
          signal,
          async () => ({
            body,
            output: await files.allocate(outputDirectory),
          }),
        );
      }),
  );
  server.registerTool(
    "generate_speech",
    {
      description:
        "Generate a standalone MP3 from text using Edge TTS with optional voice, rate, pitch and volume. Pass waitMs to wait for the MP3; use wait_media_job if still running.",
      inputSchema: { ...speechInput, idempotencyKey, waitMs },
    },
    ({ outputDirectory, idempotencyKey: key, waitMs: duration, ...body }, { signal }) =>
      runTool(() =>
        submitAndWait(duration, "speech", { body, outputDirectory }, key, signal, async () => ({
          body,
          output: await files.allocate(outputDirectory),
        })),
      ),
  );
  server.registerTool(
    "create_vocabulary_quiz_video",
    {
      description:
        "Submit a vocabulary quiz video using shared paths, Media file IDs, or HTTP Base64 uploads. Pass waitMs to wait for the MP4; use wait_media_job if still running.",
      inputSchema: { ...quizInput, idempotencyKey, waitMs },
    },
    ({ idempotencyKey: key, waitMs: duration, ...input }, { signal }) =>
      runTool(() => submitAndWait(duration, "video", input, key, signal, () => prepareQuiz(input))),
  );
  server.registerTool(
    "create_vocabulary_quiz_pdf",
    {
      description: "Generate a companion PDF using the same vocabulary quiz inputs as the video.",
      inputSchema: quizInput,
    },
    (input, { signal }) =>
      runTool(async () => {
        const { output, body } = await prepareQuiz(input);
        const pdf = await backend.pdf({ ...body, output_directory: output.path }, signal);
        if (pdf.files[0].path !== "quiz.pdf")
          throw new MediaError("Media backend returned no quiz PDF.");
        if (output.outputDirectory) {
          await files.saveJob(output.id, {
            kind: "video",
            backendId: output.id,
            outputDirectory: output.outputDirectory,
          });
        }
        await finish(output.id, { job_id: output.id, status: "succeeded", files: pdf.files });
        return {
          files: [await files.describeFile(output.id, "quiz.pdf", local, output.outputDirectory)],
        };
      }),
  );
  server.registerTool(
    "submit_vocabulary_quiz_pdf",
    {
      description:
        "Submit a PDF render. Pass waitMs to wait for the PDF; use wait_media_job if still running.",
      inputSchema: { ...quizInput, idempotencyKey, waitMs },
    },
    ({ idempotencyKey: key, waitMs: duration, ...input }, { signal }) =>
      runTool(() => submitAndWait(duration, "pdf", input, key, signal, () => prepareQuiz(input))),
  );
  server.registerTool(
    "cancel_media_job",
    {
      description:
        "Request cancellation of a Media job. A cancelling job is still cleaning up. Use wait_media_job for its result.",
      inputSchema: { jobId },
    },
    ({ jobId: id }, { signal }) =>
      runTool(async () => {
        const record = await files.readJob(id);
        if (!record) return { jobId: id, status: "not_found" };
        const before = await status(id, record, signal);
        if (isTerminalJob(before.status)) return { jobId: id, status: before.status };
        const accepted = await backend.cancel(record.kind, record.backendId, signal);
        const after = await status(id, record, signal);
        if (isTerminalJob(after.status)) return { jobId: id, status: after.status };
        return { jobId: id, status: accepted || "not_cancellable" };
      }),
  );
  server.registerTool(
    "get_media_job",
    {
      description:
        "Read the current state of a Media job. Use wait_media_job to wait for active jobs. A successful job returns fileIds and local paths over STDIO or authenticated download paths over HTTP.",
      inputSchema: { jobId: jobId.describe("The jobId returned when submitting the job.") },
    },
    ({ jobId: id }, { signal }) =>
      runTool(async () => {
        const record = await files.readJob(id);
        if (!record) return { jobId: id, status: "not_found" };
        const job = await status(id, record, signal);
        return describeJob(id, record, job);
      }),
  );
  server.registerTool(
    "wait_media_job",
    {
      description:
        "Wait for an existing Media job to finish, returning its files or terminal error. If the wait expires, returns its active state and same jobId; wait again without submitting a new job.",
      inputSchema: {
        jobId,
        waitMs: waitMs.describe(
          "Maximum wait in milliseconds. Defaults to 600000. Set the caller timeout higher.",
        ),
      },
    },
    ({ jobId: id, waitMs: duration }, { signal }) =>
      runTool(() => waitForJob(id, duration ?? 600_000, signal)),
  );
  server.registerTool(
    "release_media_file",
    {
      description:
        "Remove a scratch file after saving a durable copy. Shared artifacts stay in the supplied directory.",
      inputSchema: { fileId },
    },
    ({ fileId: ref }) =>
      runTool(async () => {
        await files.release(ref);
        return { fileId: ref, released: true };
      }),
  );
  return server;
};
