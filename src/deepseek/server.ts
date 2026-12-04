import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type {
  ShapeOutput,
  ZodRawShapeCompat,
} from "@modelcontextprotocol/sdk/server/zod-compat.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { fileInput, multipart } from "./files.ts";
import { synthesize, validText } from "./tts.ts";

import type { ConnectTts, DeepSeekClient } from "./types.ts";

const packageMetadata: { version: string } = JSON.parse(
  readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
);

export const toolNames = [
  "deepseek_search",
  "deepseek_fetch",
  "deepseek_ocr",
  "deepseek_asr",
  "deepseek_tts",
];
const ocrBytes = 100 * 1024 ** 2;
const asrBytes = 8 * 1024 ** 2;
const query = z
  .string()
  .max(256)
  .refine((value) => Boolean(value.trim()) && Array.from(value).length <= 128);
const url = z.url({ protocol: /^https?$/ }).refine((value) => {
  const parsed = URL.parse(value);
  return parsed?.hostname && !parsed.username && !parsed.password && value.length <= 8192;
});
const textResult = (value: unknown): CallToolResult => ({
  content: [{ type: "text", text: JSON.stringify(value) }],
});

type DeepSeekServerOptions = {
  local: boolean;
  enabled?: readonly string[];
  connect?: ConnectTts;
};

export const createDeepSeekServer = (
  deepseek: DeepSeekClient,
  { local, enabled = toolNames, connect }: DeepSeekServerOptions,
) => {
  const documentLimit = local ? ocrBytes : asrBytes;
  const server = new McpServer({ name: "loop-mcp-deepseek", version: packageMetadata.version });
  const register = <Shape extends ZodRawShapeCompat>(
    name: string,
    description: string,
    inputSchema: Shape,
    handler: (input: ShapeOutput<Shape>, signal: AbortSignal) => Promise<CallToolResult>,
  ) => {
    if (!enabled.includes(name)) return;
    server.registerTool<ZodRawShapeCompat, ZodRawShapeCompat>(
      name,
      { description, inputSchema },
      async (input, { signal }) => {
        try {
          // The SDK validates input against this tool’s registered schema before dispatch.
          return await handler(input as ShapeOutput<Shape>, signal);
        } catch (error) {
          const message =
            error instanceof Error && "code" in error && error.code === "EEXIST"
              ? "The audio output file already exists."
              : error instanceof Error
                ? error.message
                : "Tool failed.";
          return { isError: true, content: [{ type: "text", text: message }] };
        }
      },
    );
  };

  register(
    "deepseek_search",
    "Search the public web with DeepSeek. Returns ranked results and excerpts.",
    {
      query,
      count: z.number().int().min(1).max(50).optional(),
      ori_question: query.nullish(),
      localization: z
        .union([z.ipv4(), z.ipv6()])
        .optional()
        .describe("User IP, only with their consent"),
      need_content: z.boolean().optional(),
    },
    async (input, signal) => textResult(await deepseek.json("search", input, signal)),
  );

  register(
    "deepseek_fetch",
    "Fetch a public webpage with DeepSeek and return its Markdown content.",
    { url },
    async (input, signal) => textResult(await deepseek.json("fetch", input, signal)),
  );

  register(
    "deepseek_ocr",
    "Send a document or image to DeepSeek to extract text.",
    {
      file: fileInput(local, documentLimit),
      purpose: z.enum(["text_recognition", "rich_layout_recognition"]).default("text_recognition"),
    },
    async ({ file, purpose }, signal) => {
      const result = await deepseek.json(
        "ocr",
        await multipart(file, documentLimit, purpose),
        signal,
      );
      if (result && typeof result === "object" && "error" in result && result.error) {
        return { ...textResult(result), isError: true };
      }
      return textResult(result);
    },
  );

  register(
    "deepseek_asr",
    "Send a WAV or Ogg Opus recording to DeepSeek for transcription.",
    {
      file: fileInput(local, asrBytes),
    },
    async ({ file }, signal) =>
      textResult(await deepseek.json("asr", await multipart(file, asrBytes), signal)),
  );

  register(
    "deepseek_tts",
    "Synthesize a complete text into WAV audio through DeepSeek WebSocket TTS.",
    {
      text: z
        .string()
        .max(20_000)
        .refine(validText, "Text must contain 1–10,000 billed characters"),
      voice_id: z.enum(["stella", "tide"]).optional(),
      filter_markdown: z.boolean().optional(),
      ...(local
        ? { output_path: z.string().min(1).describe("Write WAV to a new local file") }
        : {}),
    },
    (input, signal) =>
      deepseek.run("tts", signal, async (deadline) => {
        const result = await synthesize(input, deepseek.apiKey, deadline, connect);
        return "data" in result ? { content: [{ type: "audio", ...result }] } : textResult(result);
      }),
  );

  return server;
};
