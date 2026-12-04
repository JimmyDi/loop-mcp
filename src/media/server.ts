import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { createBackendManager } from "./backend-manager.ts";
import type { createMediaClient } from "./client.ts";
import type { createMediaFiles } from "./files.ts";
import type { QuizInput } from "./schemas.ts";
import { imageInput, quizInput, speechInput } from "./schemas.ts";
import type { JobKind, JobRecord } from "./types.ts";
import { isTerminalJob, jobId, MediaError } from "./types.ts";

const metadata: { version: string } = JSON.parse(
  readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
);

const runTool = async (
  execute: () => Promise<Record<string, unknown>>,
): Promise<CallToolResult> => {
  try {
    const result = await execute();
    const json = JSON.stringify(result);
    return { structuredContent: result, content: [{ type: "text", text: json }] };
  } catch (error) {
    const text = error instanceof MediaError ? error.message : "Media operation failed.";
    return { isError: true, content: [{ type: "text", text }] };
  }
};

export const createMediaServer = (
  backend: ReturnType<typeof createMediaClient>,
  files: Awaited<ReturnType<typeof createMediaFiles>>,
  local: boolean,
  track?: ReturnType<typeof createBackendManager>["track"],
) => {
  const server = new McpServer({ name: "loop-mcp-media", version: metadata.version });
  const status = async (id: string, record: JobRecord, signal: AbortSignal) => {
    const stored = await files.readJobStatus(id);
    if (stored) return stored;
    const current = await backend.status(record.kind, record.backendId, signal);
    if (current) await files.saveJobStatus(id, current);
    return current;
  };
  const submit = async (kind: JobKind, data: object, signal: AbortSignal) => {
    const output = await files.allocate();
    const job = await backend.submit(kind, { ...data, output_directory: output.path }, signal);
    const record = { kind, backendId: job.job_id };
    await files.saveJob(output.id, record);
    if (isTerminalJob(job.status)) {
      await files.saveJobStatus(output.id, job);
    } else {
      track?.(output.id, async (pollSignal) => {
        const snapshot = await status(output.id, record, pollSignal);
        if (snapshot) return isTerminalJob(snapshot.status);
        await files.saveJobStatus(output.id, {
          job_id: record.backendId,
          status: "not_found",
          files: [],
        });
        return true;
      });
    }
    return { jobId: output.id, kind, status: job.status };
  };
  const quizPayload = async (input: QuizInput) => ({
    template: "vocabulary_quiz",
    title: input.title,
    width: input.width,
    height: input.height,
    fps: input.fps,
    style: { background_color: input.style?.backgroundColor },
    timing: {
      speech_tail_seconds: input.timing?.speechTailSeconds,
      minimum_question_seconds: input.timing?.minimumQuestionSeconds,
      minimum_answer_seconds: input.timing?.minimumAnswerSeconds,
    },
    questions: await Promise.all(
      input.questions.map(async (question) => ({
        sentence_with_blank: question.sentenceWithBlank,
        answer: question.answer,
        sentence_with_answer: question.sentenceWithAnswer,
        supporting_translation: question.supportingTranslation,
        supporting_translation_answer: question.supportingTranslationAnswer,
        phonetic: question.phonetic,
        question_speech_text: question.questionSpeechText,
        image_presentation: question.imagePresentation,
        image_path: await files.resolveFile(question.imageFileId),
        question_audio_path: await files.resolveFile(question.questionAudioFileId),
        answer_audio_path: await files.resolveFile(question.answerAudioFileId),
      })),
    ),
  });

  server.registerTool(
    "generate_image",
    {
      description:
        "Submit an image generation job. Poll get_media_job for the output and its fileId.",
      inputSchema: imageInput,
    },
    ({ negativePrompt, stylePreset, transparentBackground, ...input }, { signal }) =>
      runTool(() =>
        submit(
          "image",
          {
            ...input,
            negative_prompt: negativePrompt,
            style_preset: stylePreset,
            transparent_background: transparentBackground,
          },
          signal,
        ),
      ),
  );
  server.registerTool(
    "generate_speech",
    {
      description:
        "Submit Edge TTS speech synthesis. Poll get_media_job for the MP3 and its fileId.",
      inputSchema: speechInput,
    },
    (input, { signal }) => runTool(() => submit("speech", input, signal)),
  );
  server.registerTool(
    "create_vocabulary_quiz_video",
    {
      description:
        "Submit a vocabulary quiz video using fileIds from completed Media image and speech jobs. Poll get_media_job for the MP4.",
      inputSchema: quizInput,
    },
    (input, { signal }) => runTool(async () => submit("video", await quizPayload(input), signal)),
  );
  server.registerTool(
    "create_vocabulary_quiz_pdf",
    {
      description:
        "Generate a companion PDF using the same vocabulary quiz inputs and Media fileIds as the video.",
      inputSchema: quizInput,
    },
    (input, { signal }) =>
      runTool(async () => {
        const body = await quizPayload(input);
        const output = await files.allocate();
        const pdf = await backend.pdf({ ...body, output_directory: output.path }, signal);
        if (pdf.files[0].path !== "quiz.pdf")
          throw new MediaError("Media backend returned no quiz PDF.");
        return { files: [await files.describeFile(output.id, "quiz.pdf", local)] };
      }),
  );
  server.registerTool(
    "get_media_job",
    {
      description:
        "Check a Media job. Poll queued or running jobs with a short delay. A successful job returns fileIds and local paths over STDIO or authenticated download paths over HTTP.",
      inputSchema: { jobId: jobId.describe("The jobId returned when submitting the job.") },
    },
    ({ jobId: id }, { signal }) =>
      runTool(async () => {
        const record = await files.readJob(id);
        if (!record) return { jobId: id, status: "not_found" };
        const job = await status(id, record, signal);
        if (!job) return { jobId: id, status: "not_found" };
        if (job.status === "succeeded" && !job.files.length) {
          throw new MediaError("Media backend reported success without any files.");
        }
        return {
          jobId: id,
          kind: record.kind,
          status: job.status,
          ...(job.status === "failed" ? { error: "The media backend reported a failed job." } : {}),
          ...(job.duration_seconds !== undefined ? { durationSeconds: job.duration_seconds } : {}),
          ...(job.out_time_seconds !== undefined ? { renderedSeconds: job.out_time_seconds } : {}),
          ...(job.sentence_timings !== undefined ? { sentenceTimings: job.sentence_timings } : {}),
          files:
            job.status === "succeeded"
              ? await Promise.all(job.files.map(({ path }) => files.describeFile(id, path, local)))
              : [],
        };
      }),
  );
  return server;
};
