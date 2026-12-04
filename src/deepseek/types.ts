import type WebSocket from "ws";
import type { ClientOptions } from "ws";

export type DeepSeekOperation = "search" | "fetch" | "ocr" | "asr" | "tts";

export type DeepSeekClient = {
  apiKey: string;
  json: (
    name: Exclude<DeepSeekOperation, "tts">,
    body: object,
    signal: AbortSignal,
  ) => Promise<unknown>;
  run: <T>(
    name: DeepSeekOperation,
    signal: AbortSignal,
    operation: (deadline: AbortSignal) => Promise<T>,
  ) => Promise<T>;
};

export type TtsInput = {
  text: string;
  voice_id?: "stella" | "tide";
  filter_markdown?: boolean;
  output_path?: string;
};

export type ConnectTts = (url: URL, options: ClientOptions) => WebSocket;
