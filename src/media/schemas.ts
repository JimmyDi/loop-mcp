import { z } from "zod";
import { fileId } from "./types.ts";

const text = (max: number) => z.string().trim().min(1).max(max);
const sharedPath = z.string().min(1).max(4096);
export const idempotencyKey = z
  .string()
  .regex(/^[A-Za-z0-9._:-]{1,128}$/)
  .optional()
  .describe("Reuse the same key and inputs to recover a submission without creating another job.");
export const outputDirectory = sharedPath
  .optional()
  .describe(
    "Omit to use Media scratch storage. Pass only an existing writable directory inside the configured shared artifact root (LOOP_MCP_MEDIA_ARTIFACT_ROOT). The host working directory is not automatically a shared output directory. Results are written in a new job subdirectory.",
  );
const dimension = (min: number, max: number, multiple: number) =>
  z.number().int().min(min).max(max).multipleOf(multiple).optional();

export const imageInput = {
  outputDirectory,
  prompt: text(10_000),
  negativePrompt: z.string().max(10_000).optional(),
  width: dimension(256, 2048, 8),
  height: dimension(256, 2048, 8),
  seed: z.number().int().nonnegative().optional(),
  steps: z.number().int().min(1).max(100).optional(),
  cfg: z.number().min(1).max(30).optional(),
  stylePreset: z.enum(["raw", "cutout", "scene"]).optional(),
  transparentBackground: z.boolean().optional(),
};

const percent = z
  .string()
  .max(12)
  .regex(/^[+-]\d+%$/)
  .optional();
export const speechInput = {
  outputDirectory,
  text: text(10_000),
  voice: text(100).optional(),
  rate: percent,
  pitch: z
    .string()
    .max(12)
    .regex(/^[+-]\d+Hz$/)
    .optional(),
  volume: percent,
};

const quizQuestion = z.strictObject({
  sentenceWithBlank: text(300).refine((value) => value.split("____").length === 2),
  answer: text(100),
  sentenceWithAnswer: text(300),
  supportingTranslation: text(200),
  supportingTranslationAnswer: text(80),
  phonetic: text(100),
  questionSpeechText: text(300),
  imagePath: sharedPath.optional(),
  imageBase64: z
    .base64()
    .min(4)
    .max(4 * 1024 * 1024)
    .optional(),
  imageFileId: fileId.refine((value) => value.endsWith(".png")).optional(),
  questionAudioPath: sharedPath.optional(),
  questionAudioBase64: z
    .base64()
    .min(4)
    .max(4 * 1024 * 1024)
    .optional(),
  questionAudioFileId: fileId.refine((value) => value.endsWith(".mp3")).optional(),
  answerAudioPath: sharedPath.optional(),
  answerAudioBase64: z
    .base64()
    .min(4)
    .max(4 * 1024 * 1024)
    .optional(),
  answerAudioFileId: fileId.refine((value) => value.endsWith(".mp3")).optional(),
  imagePresentation: z.enum(["contain", "photo"]).optional(),
});

export const quizInput = {
  outputDirectory,
  title: text(120).optional(),
  questions: z.array(quizQuestion).min(1).max(20),
  width: dimension(540, 2160, 2),
  height: dimension(960, 3840, 2),
  fps: z.number().int().min(15).max(60).optional(),
  style: z
    .strictObject({
      backgroundColor: z
        .string()
        .regex(/^#?[A-Fa-f0-9]{6}$/)
        .optional(),
      watermark: z
        .strictObject({
          text: z
            .string()
            .refine(
              (value) => [...value].length <= 64 && !/[\p{Cc}\p{Cs}\u2028\u2029]/u.test(value),
              {
                message: "Watermark must be single-line text of up to 64 characters.",
              },
            )
            .trim()
            .min(1)
            .describe(
              "Single-line watermark text (up to 64 characters) for the lower-right corner.",
            ),
        })
        .optional()
        .describe("Omit for no watermark."),
    })
    .optional(),
  timing: z
    .strictObject({
      speechTailSeconds: z.number().min(0).max(5).optional(),
      minimumQuestionSeconds: z.number().min(0.5).max(30).optional(),
      minimumAnswerSeconds: z.number().min(0.5).max(30).optional(),
    })
    .optional(),
};

export type QuizInput = z.output<z.ZodObject<typeof quizInput>>;
