import { z } from "zod";
import { fileId } from "./types.ts";

const text = (max: number) => z.string().trim().min(1).max(max);
const dimension = (min: number, max: number, multiple: number) =>
  z.number().int().min(min).max(max).multipleOf(multiple).optional();

export const imageInput = {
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
  imageFileId: fileId.refine((value) => value.endsWith(".png")),
  questionAudioFileId: fileId.refine((value) => value.endsWith(".mp3")),
  answerAudioFileId: fileId.refine((value) => value.endsWith(".mp3")),
  imagePresentation: z.enum(["contain", "photo"]).optional(),
});

export const quizInput = {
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
