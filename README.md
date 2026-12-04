# Loop MCP

A collection of standalone Model Context Protocol servers. Requires Node.js 24 or newer.

| Command | Server |
| --- | --- |
| `loop-mcp-deepseek` | DeepSeek Search, Fetch, OCR, ASR and TTS |
| `loop-mcp-media` | Image generation, Edge TTS and vocabulary quiz video/PDF |

## DeepSeek

### STDIO

From a source checkout, run `pnpm install --frozen-lockfile`. Configure your MCP client to start `node` with the absolute path to `src/deepseek/cli.ts` as its first argument. Pass `DEEPSEEK_API_KEY` as an environment variable or add `--env-file PATH` to the command.

Once a version with the named entry points is published, use `npx` as the command and pass these arguments separately:

```text
-y
--package=@loop-harness/mcp
--
loop-mcp-deepseek
```

STDIO runs with the invoking user's filesystem access. OCR and ASR take `file.path` and send the file to DeepSeek. TTS takes `output_path` and writes a new WAV without replacing an existing file. Parent directories must exist.

### Streamable HTTP

Generate a separate client token with `openssl rand -hex 32` and store it as `LOOP_MCP_HTTP_TOKEN` alongside the DeepSeek key in your local environment. Start the server:

```bash
node src/deepseek/cli.ts --transport http --env-file .env
```

Connect to `http://127.0.0.1:8787/mcp` using Streamable HTTP with an `Authorization: Bearer <client-token>` header. The server uses stateless POST requests from native clients. Put it behind HTTPS before allowing remote connections. `--host` and `--port` override the localhost defaults.

OCR and ASR take `file.filename` and `file.base64` over HTTP, up to 8 MiB per file. TTS returns WAV as MCP audio content. Clients must support audio results and allow time for synthesis. For long output where base64 would be expensive, use STDIO with a local output path. HTTP client disconnect cancels local work. DeepSeek may finish and bill an OCR job after receiving its file.

### Tools

| Tool | Description |
| --- | --- |
| `deepseek_search` | Searches public webpages. Defaults to the upstream result count and summary-only output. |
| `deepseek_fetch` | Returns a public webpage's main content as Markdown. |
| `deepseek_ocr` | Extracts text from a document or image. Supports normal and layout-aware recognition. STDIO supports files up to 100 MiB. |
| `deepseek_asr` | Transcribes 16-bit PCM WAV or Ogg Opus audio up to 8 MiB and 120 seconds. |
| `deepseek_tts` | Sends complete text in chunks over DeepSeek WebSocket and assembles the returned PCM as WAV. |

Set `LOOP_MCP_TOOLS` to a comma-separated allowlist of tool names to expose a subset. All five are enabled by default. Per-tool queues and concurrency limits are process-local. Requests are never automatically repeated. Upstream timeouts and billing vary by tool.

[Search and Fetch](https://api-docs.deepseek.com/guides/search/) · [OCR](https://api-docs.deepseek.com/guides/ocr/) · [ASR](https://api-docs.deepseek.com/guides/asr/) · [TTS](https://api-docs.deepseek.com/guides/tts/)

## Media

Run the [standalone Python media backend](src/media-backend/README.md) from this repository, or connect an existing compatible deployment.

Media connects to an independently running media backend that implements the image, Edge TTS, and vocabulary quiz endpoints. The MCP process and backend must see the same output directory at the same absolute path. Use a directory writable by both processes. Media creates `.sedona/artifacts/media-mcp/<jobId>/` under it for backend compatibility.

| Environment variable | Purpose |
| --- | --- |
| `LOOP_MCP_MEDIA_MODE` | `external` (default) connects to a running backend. `managed` starts its own Python backend when a tool needs it. |
| `LOOP_MCP_MEDIA_URL` | Media backend HTTP(S) origin in external mode. |
| `LOOP_MCP_MEDIA_BACKEND_DIR` | Absolute path to the Python backend source directory in managed mode. Defaults to `src/media-backend` in a checkout. |
| `LOOP_MCP_MEDIA_PYTHON` | Optional Python executable for managed mode. Defaults to the backend's local `.venv` when present. |
| `LOOP_MCP_MEDIA_DIRECTORY` | Absolute base directory on the shared filesystem. Required. |
| `LOOP_MCP_MEDIA_TOKEN` | Backend bearer token for external mode. Set it to the backend’s `LOCAL_SERVICE_TOKEN` if configured. |
| `LOOP_MCP_HTTP_TOKEN` | Separate client bearer token, required only for Streamable HTTP. |

### STDIO

From a checkout, run `pnpm install --frozen-lockfile` and configure the client to run `node` with the absolute path to `src/media/cli.ts`. Pass the variables above through the client environment, or supply `--env-file PATH`. After release, the npm command will be `npx -y --package=@loop-harness/mcp -- loop-mcp-media`.

### Streamable HTTP

From a checkout, start the listener with the desired environment. The example uses a separate port so Media and DeepSeek can run side by side.

```bash
node src/media/cli.ts --transport http --port 8788 --env-file PATH
```

Connect to `http://127.0.0.1:8788/mcp` with `Authorization: Bearer <client-token>`. For downloads, resolve each returned `downloadPath` against the same origin and send the same authorization header. HTTP tool results omit filesystem paths. All clients with the HTTP token share the same Media instance and file scope. Use separate deployments and tokens for separate trust groups, and use HTTPS for remote connections.

### Managed Python lifecycle

Set `LOOP_MCP_MEDIA_MODE=managed` and `LOOP_MCP_MEDIA_DIRECTORY` before starting either transport. Install the [Python dependencies](src/media-backend/README.md) once. When launching the npm package, point `LOOP_MCP_MEDIA_BACKEND_DIR` at that installed Python backend directory. Leave the external backend URL and token unset.

The first operation that requires Python starts one child process on an automatically assigned loopback port. Tool discovery, cached job status, and HTTP downloads can run without Python. Media MCP polls queued and running jobs even when the client stops polling. After the last active job and request finish, five minutes of inactivity shuts down only this child. Terminal job snapshots are stored with outputs so `get_media_job` can reopen completed results across process restarts. On CLI exit, the managed Python process shuts down and in-progress jobs may be interrupted. ComfyUI runs separately.

### Tools and workflow

1. Submit `generate_image` and `generate_speech`, then poll `get_media_job` with each `jobId` until it reaches a terminal status. Poll with a short delay while the status is `queued` or `running`.
2. Pass the returned `fileId` values as `imageFileId`, `questionAudioFileId` and `answerAudioFileId` in each `create_vocabulary_quiz_video` question. Poll the video job in the same way. Existing workflows that used session artifact IDs must pass these Media file IDs instead.
3. Optionally call `create_vocabulary_quiz_pdf` with the same quiz input. This is a separate synchronous request with a 45-second backend deadline. It returns a file result without requiring another status call.
4. Use the `path` returned over STDIO to import local files into your client, or use `downloadPath` over HTTP. Input media for quizzes must come from this Media deployment. Job and file records stay in the configured directory until removed by its operator. Active job status is available while the backend retains the job.

## Security

See the [security policy](SECURITY.md) for private vulnerability reporting and deployment guidance.

## Development and releases

Each service owns its CLI, tool schemas, provider code and colocated tests in its directory under `src/`. `src/shared/` contains the CLI launcher and HTTP transport used by service entry points.

Run `pnpm check` for lint and type checks and `pnpm test` for the Node.js test suite. Tests use local fixtures and require no API key. `pnpm build` compiles the service entry points to `dist/`. `pnpm pack` runs the build and packages the compiled JavaScript.

Before uploading changes, follow the [sensitive-data checks and optional pre-push hook setup](CONTRIBUTING.md#sensitive-data-before-upload).

CI checks Linux, macOS and Windows. Release tags must match the package version and point to a commit on `master`. The release workflow publishes the Linux tarball tested by CI after the full matrix passes. Configure npm Trusted Publishing for the GitHub repository and `release.yml` after bootstrapping the package. Only the publish job receives an OIDC token.
