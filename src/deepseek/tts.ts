import { on, once } from "node:events";
import type { FileHandle } from "node:fs/promises";
import { link, lstat, mkdtemp, open, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import WebSocket from "ws";

import type { ConnectTts, TtsInput } from "./types.ts";

type TtsResult =
  | { path: string; bytes: number; mimeType: string }
  | { data: string; mimeType: string };

type TtsMessage = [data: Buffer, binary: boolean];

const wavHeader = (size: number) => {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(size + 36, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(24_000, 24);
  header.writeUInt32LE(48_000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(size, 40);
  return header;
};

const writeAll = async (file: FileHandle, buffer: Buffer, position: number | null = null) => {
  let offset = 0;
  while (offset < buffer.length) {
    const { bytesWritten } = await file.write(
      buffer,
      offset,
      buffer.length - offset,
      position === null ? null : position + offset,
    );
    if (!bytesWritten) throw new Error("Could not write synthesized audio.");
    offset += bytesWritten;
  }
};

export const validText = (value: string) => {
  let billed = 0;
  for (const character of value) {
    billed += /\p{Script=Han}/u.test(character) ? 2 : 1;
    if (billed > 10_000) return false;
  }
  return Boolean(value.trim()) && Buffer.byteLength(value) <= 65_536;
};

const sendText = async (socket: WebSocket, text: string, signal: AbortSignal) => {
  const send = async (event: { event: "text"; text: string } | { event: "finish_text" }) => {
    signal.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      socket.send(JSON.stringify(event), (error) => (error ? reject(error) : resolve()));
    });
  };
  const chars = Array.from(text);
  for (let offset = 0; offset < chars.length; offset += 1024) {
    await send({ event: "text", text: chars.slice(offset, offset + 1024).join("") });
  }
  await send({ event: "finish_text" });
};

const collect = async (
  messages: AsyncIterable<TtsMessage>,
  file: FileHandle,
  signal: AbortSignal,
) => {
  let size = 0;
  for await (const [data, binary] of messages) {
    signal.throwIfAborted();
    if (!binary) {
      const message = JSON.parse(data.toString());
      if (message.event !== "finish") continue;
      if (message.code !== "success")
        throw new Error(
          "DeepSeek TTS failed: " +
            (String(message.code).match(/^[a-z_]{1,48}$/)?.[0] ?? "unknown_error"),
        );
      if (size === 0 || size % 2 !== 0) throw new Error("DeepSeek returned invalid PCM audio.");
      return size;
    }
    size += data.length;
    if (size > 48_000 * 60 * 30) throw new Error("DeepSeek TTS exceeded the audio limit.");
    await writeAll(file, data);
  }
  throw new Error("DeepSeek TTS disconnected before completion.");
};

export const synthesize = async (
  input: TtsInput,
  apiKey: string,
  signal: AbortSignal,
  connect: ConnectTts = (url, options) => new WebSocket(url, options),
): Promise<TtsResult> => {
  const target = input.output_path ? resolve(input.output_path) : undefined;
  if (target) {
    const existing = await lstat(target).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
    if (existing) throw new Error("The audio output file already exists.");
  }
  const directory = await mkdtemp(join(target ? dirname(target) : tmpdir(), "loop-mcp-"));
  const temporary = join(directory, "audio.wav");
  try {
    const file = await open(temporary, "wx", 0o600);
    let size: number;
    try {
      await writeAll(file, wavHeader(0));
      signal.throwIfAborted();
      const url = new URL("wss://api.deepseek.com/v1/tools/tts");
      url.search = new URLSearchParams({
        voice_id: input.voice_id ?? "stella",
        format: "pcm",
        filter_markdown: String(input.filter_markdown ?? true),
      }).toString();
      const socket = connect(url, {
        headers: { authorization: `Bearer ${apiKey}` },
        handshakeTimeout: 15_000,
        maxPayload: 1_048_576,
        perMessageDeflate: false,
      });
      const abort = () => socket.terminate();
      signal.addEventListener("abort", abort, { once: true });
      // ws emits a Buffer for each message with its default binary type.
      const messages = on(socket, "message", {
        signal,
        close: ["close"],
        highWaterMark: 16,
        lowWaterMark: 4,
      }) as NodeJS.AsyncIterator<TtsMessage>;
      try {
        await once(socket, "open", { signal });
        const sending = sendText(socket, input.text, signal);
        const receiving = collect(messages, file, signal);
        try {
          [, size] = await Promise.all([sending, receiving]);
        } finally {
          socket.terminate();
          await Promise.allSettled([sending, receiving]);
        }
      } finally {
        signal.removeEventListener("abort", abort);
        await messages.return?.();
        socket.terminate();
      }
      await writeAll(file, wavHeader(size), 0);
    } finally {
      await file.close();
    }
    signal.throwIfAborted();
    if (target) {
      await link(temporary, target);
      return { path: target, bytes: size + 44, mimeType: "audio/wav" };
    }
    const audio = await readFile(temporary, { signal });
    return { data: audio.toString("base64"), mimeType: "audio/wav" };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
};
