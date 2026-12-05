import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { createBackendManager } from "./backend-manager.ts";
import type { createMediaClient } from "./client.ts";
import type { createMediaFiles } from "./files.ts";
import type { QuizInput } from "./schemas.ts";
import { imageInput, quizInput, speechInput } from "./schemas.ts";
import type { JobKind, JobRecord, JobStatus } from "./types.ts";
import { fileId, isTerminalJob, jobId, MediaError } from "./types.ts";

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
    data: object,
    signal: AbortSignal,
    output: Awaited<ReturnType<typeof files.allocate>>,
  ) => {
    const job = await backend.submit(kind, { ...data, output_directory: output.path }, signal);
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
      throw error;
    }
  };

  server.registerTool(
    "generate_image",
    {
      description:
        "Generate a standalone PNG from a prompt with optional dimensions, negative prompt, style and transparency. Poll get_media_job for the output.",
      inputSchema: imageInput,
    },
    (
      { outputDirectory, negativePrompt, stylePreset, transparentBackground, ...input },
      { signal },
    ) =>
      runTool(async () =>
        submit(
          "image",
          {
            ...input,
            negative_prompt: negativePrompt,
            style_preset: stylePreset,
            transparent_background: transparentBackground,
          },
          signal,
          await files.allocate(outputDirectory),
        ),
      ),
  );
  server.registerTool(
    "generate_speech",
    {
      description:
        "Generate a standalone MP3 from text using Edge TTS with optional voice, rate, pitch and volume. Poll get_media_job for the MP3.",
      inputSchema: speechInput,
    },
    ({ outputDirectory, ...input }, { signal }) =>
      runTool(async () => submit("speech", input, signal, await files.allocate(outputDirectory))),
  );
  server.registerTool(
    "create_vocabulary_quiz_video",
    {
      description:
        "Submit a vocabulary quiz video using shared paths, Media file IDs, or HTTP Base64 uploads. Poll get_media_job for the MP4.",
      inputSchema: quizInput,
    },
    (input, { signal }) =>
      runTool(async () => {
        const { output, body } = await prepareQuiz(input);
        return submit("video", body, signal, output);
      }),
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
              ? await Promise.all(
                  job.files.map(({ path }) =>
                    files.describeFile(id, path, local, record.outputDirectory),
                  ),
                )
              : [],
        };
      }),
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
