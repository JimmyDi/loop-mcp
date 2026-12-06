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

const fixtureBackend = (submissions: Map<string, number>, image: { ready: boolean }) => {
  const jobs = new Map<
    string,
    {
      path: string;
      resource: string;
      name: string;
      status: string;
      stalled: boolean;
      legacy: boolean;
    }
  >();
  return createServer(async (req, res) => {
    try {
      assert.equal(req.headers.authorization, "Bearer fixture-backend");
      if (req.url === "/v1/image/health" && !image.ready) {
        return res.writeHead(503).end(
          JSON.stringify({
            ok: false,
            code: "image_models_missing",
            missing_models: ["COMFYUI_FLUX_VAE"],
          }),
        );
      }
      if (req.url?.endsWith("/health")) {
        return res.end(JSON.stringify({ ok: true }));
      }
      if (req.method === "DELETE") {
        const job = jobs.get(req.url ?? "");
        if (!job) return res.writeHead(409).end();
        job.status = "cancelled";
        return res.end(JSON.stringify({ job_id: job.resource, status: job.status }));
      }
      if (req.method === "GET" && req.url?.endsWith("/events")) {
        const job = jobs.get(req.url.slice(0, -"/events".length));
        if (!job || job.legacy) return res.writeHead(404).end();
        res.writeHead(200, { "content-type": "text/event-stream" });
        const event = (snapshot: object) =>
          `event: status\r\ndata: ${JSON.stringify(snapshot)}\r\n\r\n`;
        res.write(": keep-alive\r\n\r\n");
        res.write(event({ job_id: job.resource, status: "running" }));
        if (job.stalled) {
          job.stalled = false;
          return;
        }
        await writeFile(join(job.path, job.name), job.name);
        job.status = "succeeded";
        const frame = event({
          job_id: job.resource,
          status: "succeeded",
          files: [{ path: job.name }],
        });
        res.write(frame.slice(0, -1));
        return res.end(frame.slice(-1));
      }
      if (req.method === "GET") {
        const job = jobs.get(req.url ?? "");
        if (!job) return res.writeHead(404).end();
        const id = job.resource;
        if (job.status === "cancelled") {
          return res.end(JSON.stringify({ job_id: id, status: "cancelled", files: [] }));
        }
        if (job.status === "failed") {
          return res.end(
            JSON.stringify({
              job_id: id,
              status: "failed",
              error_code: "invalid_asset",
              stage: "prepare",
            }),
          );
        }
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
      if (req.url === "/health/output") {
        const ok = typeof body.directory === "string";
        return res.writeHead(ok ? 200 : 503).end(JSON.stringify({ ok }));
      }
      const path = body.output_directory;
      if (req.url === "/v1/image/jobs") {
        if (!image.ready) {
          return res
            .writeHead(503)
            .end(JSON.stringify({ error: { code: "image_models_missing" } }));
        }
        assert.equal(body.style_preset, "cutout");
        assert.equal(body.transparent_background, true);
      }
      if (req.url === "/v1/tts/jobs") {
        assert.equal(body.voice, "en-US-JennyNeural");
        assert.equal(body.rate, "-10%");
      }
      if (
        req.url === "/v1/video/template-jobs" ||
        req.url?.startsWith("/v1/video/vocabulary-quiz/pdf")
      ) {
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
        "/v1/video/vocabulary-quiz/pdf-jobs": ["/v1/video/jobs", "quiz.pdf"],
      }[req.url ?? ""];
      assert.ok(resource);
      if (typeof body.title === "string") {
        submissions.set(body.title, (submissions.get(body.title) ?? 0) + 1);
      }
      const id = String(jobs.size + 1);
      jobs.set([resource[0], id].join("/"), {
        path,
        stalled: body.prompt === "Slow fixture",
        legacy: body.prompt === "Legacy fixture",
        resource: id,
        name: resource[1],
        status: body.title === "Failed fixture" ? "failed" : "running",
      });
      if (body.title === "Lost response fixture") return res.writeHead(503).end();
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
    const submissions = new Map<string, number>();
    const imageHealth = { ready: true };
    const backend = fixtureBackend(submissions, imageHealth);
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
      const catalog = await client.listTools();
      for (const name of ["generate_image", "generate_speech"]) {
        const tool = catalog.tools.find((tool) => tool.name === name);
        assert.ok(tool);
        assert.match(
          JSON.stringify(tool.inputSchema.properties?.outputDirectory),
          /Omit to use Media scratch storage/,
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
      imageHealth.ready = false;
      assert.deepEqual(await call("check_media_ready", { checks: ["image"] }), {
        ready: false,
        checks: [
          {
            name: "image",
            ok: false,
            code: "image_models_missing",
            missingModels: ["COMFYUI_FLUX_VAE"],
          },
        ],
      });
      const imageArgs = {
        prompt: "A glass of milk",
        stylePreset: "cutout",
        transparentBackground: true,
        idempotencyKey: "fixture-image-models",
      };
      const rejection = await client.callTool({ name: "generate_image", arguments: imageArgs });
      assert.equal(rejection.isError, true);
      assert.deepEqual(rejection.structuredContent, {
        error: {
          code: "image_models_missing",
          stage: "prepare",
          message: "The configured models are missing from ComfyUI.",
        },
      });
      imageHealth.ready = true;
      const image = await complete("generate_image", imageArgs);
      const waitedImage = await call("generate_image", { ...imageArgs, waitMs: 600_000 });
      assert.equal(jobState.parse(waitedImage).status, "succeeded");
      assert.deepEqual(fileResult.parse(waitedImage).files, [image]);
      const slowArgs = { ...imageArgs, prompt: "Slow fixture", idempotencyKey: "slow-fixture" };
      const slow = submitted.parse(await call("generate_image", slowArgs));
      const waiting = z.object({ jobId: z.uuidv4(), status: z.enum(["queued", "running"]) });
      assert.equal(
        waiting.parse(await call("wait_media_job", { jobId: slow.jobId, waitMs: 300 })).jobId,
        slow.jobId,
      );
      const resumed = await call("wait_media_job", { jobId: slow.jobId, waitMs: 600_000 });
      assert.equal(jobState.parse(resumed).status, "succeeded");
      assert.equal(fileResult.parse(resumed).files[0].fileId, [slow.jobId, "image.png"].join("/"));
      const legacy = await call("generate_image", {
        ...imageArgs,
        prompt: "Legacy fixture",
        idempotencyKey: "legacy-fixture",
        waitMs: 10_000,
      });
      assert.equal(jobState.parse(legacy).status, "succeeded");
      const speech = fileResult.parse(
        await call("generate_speech", {
          text: "It is",
          voice: "en-US-JennyNeural",
          rate: "-10%",
          waitMs: 10_000,
        }),
      ).files[0];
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
      const readiness = z.object({
        ready: z.boolean(),
        checks: z.array(z.object({ ok: z.boolean() })),
      });
      const check = readiness.parse(await call("check_media_ready", { outputDirectory: shared }));
      assert.equal(check.ready, true);
      assert.equal(check.checks.length, 5);
      const badOutput = await call("check_media_ready", {
        checks: ["output"],
        outputDirectory: directory,
      });
      assert.deepEqual(badOutput, {
        ready: false,
        checks: [{ name: "output", ok: false, code: "output_unwritable" }],
      });
      const submission = { ...styledQuiz, idempotencyKey: "fixture-pdf" };
      const asyncPdf = submitted.parse(await call("submit_vocabulary_quiz_pdf", submission));
      const replay = z
        .object({ jobId: z.uuidv4(), reused: z.literal(true) })
        .parse(await call("submit_vocabulary_quiz_pdf", submission));
      assert.equal(replay.jobId, asyncPdf.jobId);
      const conflict = await client.callTool({
        name: "submit_vocabulary_quiz_pdf",
        arguments: { ...submission, title: "Changed title" },
      });
      assert.equal(conflict.isError, true);
      assert.equal(
        z.object({ error: z.object({ code: z.string() }) }).parse(conflict.structuredContent).error
          .code,
        "idempotency_conflict",
      );
      await call("get_media_job", { jobId: asyncPdf.jobId });
      const asyncFile = fileResult.parse(await call("get_media_job", { jobId: asyncPdf.jobId }))
        .files[0];
      assert.equal(asyncFile.name, "quiz.pdf");
      const cancellable = submitted.parse(await call("submit_vocabulary_quiz_pdf", styledQuiz));
      assert.deepEqual(await call("cancel_media_job", { jobId: cancellable.jobId }), {
        jobId: cancellable.jobId,
        status: "cancelled",
      });
      const failure = submitted.parse(
        await call("submit_vocabulary_quiz_pdf", { ...styledQuiz, title: "Failed fixture" }),
      );
      const failureStatus = z
        .object({ error: z.object({ code: z.string(), stage: z.string() }) })
        .parse(await call("get_media_job", { jobId: failure.jobId }));
      assert.equal(failureStatus.error.code, "invalid_asset");
      assert.equal(failureStatus.error.stage, "prepare");
      const lost = {
        ...styledQuiz,
        idempotencyKey: "ambiguous-pdf",
        title: "Lost response fixture",
      };
      const firstLost = await call("submit_vocabulary_quiz_pdf", lost);
      assert.equal(z.object({ status: z.string() }).parse(firstLost).status, "submission_unknown");
      assert.deepEqual(await call("submit_vocabulary_quiz_pdf", lost), firstLost);
      assert.equal(submissions.get(lost.title), 1);
      const concurrent = {
        ...styledQuiz,
        idempotencyKey: "concurrent-pdf",
        title: "Concurrent fixture",
      };
      const oneId = z.object({ jobId: z.uuidv4() });
      const responses = await Promise.all(
        [0, 1].map(() => call("submit_vocabulary_quiz_pdf", concurrent)),
      );
      assert.equal(oneId.parse(responses[0]).jobId, oneId.parse(responses[1]).jobId);
      assert.equal(submissions.get(concurrent.title), 1);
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
