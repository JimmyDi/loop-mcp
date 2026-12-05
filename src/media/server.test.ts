import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { z } from "zod";
import { createHttp } from "../shared/http.ts";
import { createMediaClient } from "./client.ts";
import { createMediaFiles } from "./files.ts";
import { createMediaServer } from "./server.ts";

const listen = async (server: Server) => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const url = new URL("http://127.0.0.1");
  url.port = String(address.port);
  return url;
};

const quizStyle = {
  backgroundColor: "#D9F1F7",
  watermark: { text: "Fixture 学习" },
};

const fixtureBackend = () => {
  const jobs = new Map<string, { path: string; resource: string; name: string; status: string }>();
  return createServer(async (req, res) => {
    try {
      assert.equal(req.headers.authorization, "Bearer fixture-backend");
      if (req.method === "GET") {
        const job = jobs.get(req.url ?? "");
        if (!job) return res.writeHead(404).end();
        const id = job.resource;
        if (job.status === "running") {
          job.status = "succeeded";
          return res.end(JSON.stringify({ job_id: id, status: "running", files: [] }));
        }
        await writeFile(join(job.path, job.name), job.name);
        return res.end(
          JSON.stringify({ job_id: id, status: "succeeded", files: [{ path: job.name }] }),
        );
      }
      let json = "";
      for await (const chunk of req) json += String(chunk);
      const body = JSON.parse(json);
      const path = body.output_directory;
      if (req.url === "/v1/image/jobs") {
        assert.equal(body.style_preset, "cutout");
        assert.equal(body.transparent_background, true);
      }
      if (req.url === "/v1/tts/jobs") {
        assert.equal(body.voice, "en-US-JennyNeural");
        assert.equal(body.rate, "-10%");
      }
      if (req.url === "/v1/video/template-jobs" || req.url === "/v1/video/vocabulary-quiz/pdf") {
        assert.equal(body.template, "vocabulary_quiz");
        assert.deepEqual(
          body.style,
          body.width === 720
            ? { background_color: quizStyle.backgroundColor, watermark: quizStyle.watermark }
            : {},
        );
        assert.equal(body.questions[0].sentence_with_blank, "It is ____.");
        assert.match(await readFile(body.questions[0].image_path, "utf8"), /image\.png$/);
        assert.match(await readFile(body.questions[0].question_audio_path, "utf8"), /speech\.mp3$/);
        assert.match(await readFile(body.questions[0].answer_audio_path, "utf8"), /speech\.mp3$/);
      }
      if (req.url === "/v1/video/vocabulary-quiz/pdf") {
        await writeFile(join(path, "quiz.pdf"), "quiz.pdf");
        return res.end(JSON.stringify({ files: [{ path: "quiz.pdf" }] }));
      }
      const resource = {
        "/v1/image/jobs": ["/v1/image/jobs", "image.png"],
        "/v1/tts/jobs": ["/v1/tts/jobs", "speech.mp3"],
        "/v1/video/template-jobs": ["/v1/video/jobs", "video.mp4"],
      }[req.url ?? ""];
      assert.ok(resource);
      const id = String(jobs.size + 1);
      jobs.set([resource[0], id].join("/"), {
        path,
        resource: id,
        name: resource[1],
        status: "running",
      });
      return res.writeHead(202).end(JSON.stringify({ job_id: id, status: "queued" }));
    } catch (error) {
      return res.writeHead(500).end(String(error));
    }
  });
};

const submitted = z.object({ jobId: z.uuidv4(), status: z.literal("queued") });
const fileResult = z.object({
  files: z
    .array(
      z.object({
        fileId: z.string(),
        name: z.string(),
        path: z.string().optional(),
        downloadPath: z.string().optional(),
      }),
    )
    .length(1),
});

for (const mode of ["stdio", "http"] as const) {
  test(["submits, polls, renders and delivers media over", mode].join(" "), async () => {
    const directory = await mkdtemp(join(tmpdir(), "mcp-media-"));
    const shared = join(await realpath(directory), "session-artifacts");
    await mkdir(shared);
    const backend = fixtureBackend();
    const client = new Client({ name: "media-test", version: "1" });
    let http: Server | undefined;
    try {
      const endpoint = await listen(backend);
      let httpOrigin: URL | undefined;
      const headers = { authorization: "Bearer fixture-mcp-client" };
      if (mode === "stdio") {
        await client.connect(
          new StdioClientTransport({
            command: process.execPath,
            args: [fileURLToPath(new URL("./cli.ts", import.meta.url))],
            env: {
              LOOP_MCP_MEDIA_URL: endpoint.href,
              LOOP_MCP_MEDIA_DIRECTORY: directory,
              LOOP_MCP_MEDIA_ARTIFACT_ROOT: shared,
              LOOP_MCP_MEDIA_TOKEN: "fixture-backend",
            },
          }),
        );
      } else {
        const files = await createMediaFiles(directory, shared);
        const backendClient = createMediaClient(endpoint.href, "fixture-backend");
        http = createHttp(
          () => createMediaServer(backendClient, files, false),
          "fixture-mcp-client",
          files.download,
        );
        httpOrigin = await listen(http);
        await client.connect(
          new StreamableHTTPClientTransport(new URL("/mcp", httpOrigin), {
            requestInit: { headers },
          }),
        );
      }
      const call = async (name: string, args: Record<string, unknown>) => {
        const result = await client.callTool({ name, arguments: args });
        assert.notEqual(result.isError, true, JSON.stringify(result.content));
        const [content] = z
          .array(z.object({ type: z.literal("text"), text: z.string() }))
          .parse(result.content);
        assert.deepEqual(JSON.parse(content.text), result.structuredContent);
        return result.structuredContent;
      };
      const jobState = z.object({ status: z.string() });
      const complete = async (name: string, args: Record<string, unknown>) => {
        const { jobId } = submitted.parse(await call(name, args));
        assert.equal(jobState.parse(await call("get_media_job", { jobId })).status, "running");
        const done = await call("get_media_job", { jobId });
        assert.equal(jobState.parse(done).status, "succeeded");
        return fileResult.parse(done).files[0];
      };
      const image = await complete("generate_image", {
        prompt: "A glass of milk",
        stylePreset: "cutout",
        transparentBackground: true,
      });
      const speech = await complete("generate_speech", {
        text: "It is",
        voice: "en-US-JennyNeural",
        rate: "-10%",
      });
      const quiz = {
        questions: [
          {
            sentenceWithBlank: "It is ____.",
            answer: "sour",
            sentenceWithAnswer: "It is sour.",
            supportingTranslation: "这是酸的。",
            supportingTranslationAnswer: "酸的",
            phonetic: "/saʊər/",
            questionSpeechText: "It is",
            imageFileId: image.fileId,
            questionAudioFileId: speech.fileId,
            answerAudioFileId: speech.fileId,
          },
        ],
      };
      for (const text of ["", "  ", "Line\nbreak", "Trailing newline\n", "x".repeat(65)]) {
        const result = await client.callTool({
          name: "create_vocabulary_quiz_pdf",
          arguments: { ...quiz, style: { watermark: { text } } },
        });
        assert.equal(result.isError, true);
      }
      const styledQuiz = {
        ...quiz,
        width: 720,
        style: { ...quizStyle, watermark: { text: "  Fixture 学习  " } },
      };
      const video = await complete("create_vocabulary_quiz_video", styledQuiz);
      const pdf = fileResult.parse(await call("create_vocabulary_quiz_pdf", styledQuiz)).files[0];
      assert.equal(video.name, "video.mp4");
      assert.equal(pdf.name, "quiz.pdf");
      const sharedImage = await complete("generate_image", {
        prompt: "A glass of milk",
        stylePreset: "cutout",
        transparentBackground: true,
        outputDirectory: shared,
      });
      assert.ok(sharedImage.path?.startsWith(shared));
      assert.ok(sharedImage.path);
      assert.equal(await readFile(sharedImage.path, "utf8"), "image.png");
      const sharedRelease = await client.callTool({
        name: "release_media_file",
        arguments: { fileId: sharedImage.fileId },
      });
      assert.equal(sharedRelease.isError, true);
      const [sharedJob] = sharedImage.fileId.split("/");
      const scratch = join(directory, "loop-mcp-media");
      await assert.rejects(readFile(join(scratch, sharedJob, "image.png")), { code: "ENOENT" });
      const invalid = await client.callTool({
        name: "generate_image",
        arguments: {
          prompt: "A glass of milk",
          outputDirectory: directory,
        },
      });
      assert.equal(invalid.isError, true);
      const {
        imageFileId: _image,
        questionAudioFileId,
        answerAudioFileId,
        ...question
      } = quiz.questions[0];
      const sharedPdf = fileResult.parse(
        await call("create_vocabulary_quiz_pdf", {
          outputDirectory: shared,
          questions: [
            { ...question, imagePath: sharedImage.path, questionAudioFileId, answerAudioFileId },
          ],
        }),
      ).files[0];
      assert.ok(sharedPdf.path?.startsWith(shared));
      if (httpOrigin) {
        const audio = Buffer.from("ID3speech.mp3").toString("base64");
        const uploaded = await complete("create_vocabulary_quiz_video", {
          questions: [
            {
              ...question,
              imageBase64: Buffer.concat([
                Buffer.from("89504e470d0a1a0a", "hex"),
                Buffer.from("image.png"),
              ]).toString("base64"),
              questionAudioBase64: audio,
              answerAudioBase64: audio,
            },
          ],
        });
        const [uploadJob] = uploaded.fileId.split("/");
        await assert.rejects(readFile(join(scratch, uploadJob, "inputs", "0-image.png")), {
          code: "ENOENT",
        });
      }

      for (const file of [image, speech, video, pdf]) {
        if (httpOrigin) {
          assert.equal(file.path, undefined);
          assert.ok(file.downloadPath);
          const url = new URL(file.downloadPath, httpOrigin);
          assert.equal((await fetch(url)).status, 401);
          const authorized = await fetch(url, { headers });
          assert.equal(authorized.status, 200);
          assert.equal(await authorized.text(), file.name);
          const metadata = new URL(file.downloadPath.replace(file.name, "job.json"), httpOrigin);
          assert.equal((await fetch(metadata, { headers })).status, 404);
        } else {
          assert.equal(file.downloadPath, undefined);
          assert.ok(file.path);
          assert.equal(await readFile(file.path, "utf8"), file.name);
        }
      }
      await call("release_media_file", { fileId: video.fileId });
      await call("release_media_file", { fileId: video.fileId });
      const [videoJob] = video.fileId.split("/");
      assert.deepEqual(
        z
          .object({ status: z.string(), files: z.array(z.object({ available: z.boolean() })) })
          .parse(await call("get_media_job", { jobId: videoJob })),
        { status: "succeeded", files: [{ available: false }] },
      );
      const store = await createMediaFiles(directory, shared);
      await store.expire(0, Date.now() + 1000);
      assert.equal(await readFile(sharedImage.path, "utf8"), "image.png");
      await assert.rejects(readFile(join(scratch, image.fileId)), { code: "ENOENT" });
    } finally {
      await client.close();
      http?.closeAllConnections();
      http?.close();
      backend.closeAllConnections();
      backend.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
}
