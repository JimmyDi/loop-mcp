# Loop MCP

A collection of standalone Model Context Protocol servers. Requires Node.js 24 or newer.

| Command | Server |
| --- | --- |
| `loop-mcp-deepseek` | DeepSeek Search, Fetch, OCR, ASR and TTS |
| `loop-mcp-media` | Reserved entry point. Running it reports that the Media server is pending. |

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

## Security

See the [security policy](SECURITY.md) for private vulnerability reporting and deployment guidance.

## Development and releases

Each service owns its CLI, tool schemas, provider code and colocated tests in its directory under `src/`. `src/shared/` contains the CLI launcher and HTTP transport used by service entry points.

Run `pnpm check` for lint and type checks and `pnpm test` for the Node.js test suite. Tests use local fixtures and require no API key. `pnpm build` compiles the service entry points to `dist/`. `pnpm pack` runs the build and packages the compiled JavaScript.

Before uploading changes, follow the [sensitive-data checks and optional pre-push hook setup](CONTRIBUTING.md#sensitive-data-before-upload).

CI checks Linux, macOS and Windows. Release tags must match the package version and point to a commit on `master`. The release workflow publishes the Linux tarball tested by CI after the full matrix passes. Configure npm Trusted Publishing for the GitHub repository and `release.yml` after bootstrapping the package. Only the publish job receives an OIDC token.
