# Loop MCP

A collection of standalone Model Context Protocol servers. Requires Node.js 24 or newer. Licensed under the [Apache License 2.0](LICENSE).

| Command | Server |
| --- | --- |
| `loop-mcp-deepseek` | DeepSeek Search, Fetch, OCR, ASR and TTS |
| `loop-mcp-graph` | Microsoft Graph access to Outlook, OneDrive, To Do, OneNote and Excel |
| `loop-mcp-media` | Image generation, Edge TTS and vocabulary quiz video/PDF |

## Microsoft Graph

Create a [Microsoft Entra app registration](https://learn.microsoft.com/en-us/entra/identity-platform/quickstart-register-app)
that supports personal Microsoft accounts. Under **Authentication**, add the **Mobile and desktop applications**
platform and register `http://localhost`. Under **API permissions**, add these Microsoft Graph delegated permissions:
`Mail.ReadWrite`, `Mail.Send`, `Calendars.ReadWrite`, `Files.ReadWrite`, `Files.ReadWrite.All`,
`Tasks.ReadWrite`, `Contacts.ReadWrite` and `Notes.ReadWrite`.
Use the application (client) ID as `GRAPH_CLIENT_ID` in the MCP server environment.

Configure a local STDIO MCP server with command `npx` and these separate arguments:

```text
-y
--package=@loop-harness/mcp
--
loop-mcp-graph
```

Set the client tool timeout to at least 240 seconds for first-use sign-in. Tool discovery works without signing in.

| Tool | Inputs | Delegated permission |
| --- | --- | --- |
| `list_recent_mail` | Optional `limit` (1–25, default 5). Set `include_ids` to get IDs for opening messages. | `Mail.ReadWrite` |
| `get_mail_body` | `message_id` from `list_recent_mail`. Returns plain text up to 12,000 UTF-16 code units and a `truncated` flag. | `Mail.ReadWrite` |
| `list_calendar_events` | `start` and `end` are ISO 8601 timestamps with a UTC offset or Z. Seconds are optional. Optional `calendar_id` and `limit` (1–100, default 25). | `Calendars.ReadWrite` |
| `list_onedrive_files` | Optional `folder_id` to browse a folder, or omit it for the root. Optional `limit` (1–100, default 25). | `Files.ReadWrite` |

### Write operations

| Resource | Tools | Delegated permission |
| --- | --- | --- |
| Outlook mail | `create_mail_draft`, `update_mail_draft`, `delete_mail` | `Mail.ReadWrite` |
| Outlook mail | `send_mail_draft` | `Mail.Send` |
| Outlook calendar | `create_calendar_event`, `update_calendar_event`, `delete_calendar_event` | `Calendars.ReadWrite` |
| OneDrive | `create_onedrive_folder`, `create_onedrive_text_file`, `rename_onedrive_item`, `replace_onedrive_text_file`, `delete_onedrive_item` | `Files.ReadWrite` |

Draft tools save messages in Outlook. To send a draft, pass its message ID to `send_mail_draft`. A result with `status: "accepted"` confirms that Microsoft queued the send request. If the result is unknown, check Outlook Sent Items before retrying. Calendar listing returns event IDs for updates and deletion. Creating an event defaults to the main calendar. Supply a calendar ID to select another. Updating or deleting an existing meeting can notify attendees.
OneDrive writes support folders and UTF-8 text files. Creation fails on conflicting names, and content replacement explicitly overwrites the whole file by ID. Deleting a folder affects its contents.
The MCP client controls how it prompts for write approval. Updates, overwrites, sends and deletes carry the MCP destructive hint. The CLI does not automatically retry writes after a Graph error.

### Mail folders, search and attachments

- Use `list_mail_folders` to discover folders and `list_mail_messages` to list a folder by ID or well-known name such as `inbox`, `drafts` or `sentitems`. The list includes the message ID and draft/read state. `search_mail` searches the mailbox or a selected folder. `move_mail` returns the message ID after the move. `mark_mail_read` sets read or unread state.
- `list_mail_attachments` lists attachment metadata. `get_mail_attachment` reads a file attachment as base64, and `add_mail_attachment` attaches a base64 file to an existing draft. The file limit is under 3 MB. Item and reference attachments can appear in the list.
- `reply_mail` and `forward_mail` send through Outlook using `Mail.Send`. Microsoft returns `status: "accepted"` when it queues the send.

### Additional calendar operations

`list_calendars` returns calendar IDs for `list_calendar_events`, `create_calendar_event` and `get_calendar_availability`. Availability lists busy intervals from the selected calendar. Follow all pages before interpreting gaps. [Graph getSchedule](https://learn.microsoft.com/en-us/graph/api/calendar-getschedule?view=graph-rest-1.0) does not support querying other people's schedules with personal Microsoft accounts.

Create or update an event with `location`, `reminder_minutes`, `attendees` and `recurrence`. Updating with `add_attendees` retains the existing list and adds required attendees. Updating with `attendees` replaces the list. Outlook can send invitations or updates when meeting attendees are present. Pass `null` for location, reminder or recurrence to clear it. Recurrence uses UTC dates and accepts daily, weekly, absolute monthly or absolute yearly patterns. For a finite series, provide either `end_date` or `occurrences`. Use `seriesMasterId` from an occurrence to edit the entire series.

### OneDrive search, transfer and recovery

- `search_onedrive_files` searches the default drive. `move_onedrive_item` and `copy_onedrive_item` accept a destination folder ID in the same drive. A copy marked `accepted` is queued. Check the destination for completion.
- `share_onedrive_item` creates an anonymous `view` or `edit` link. Anyone holding the link can use the selected access.
- `read_onedrive_file_content` returns base64 bytes. Pass `nextOffset` as `offset` for the next range. Downloads and upload inputs are limited to 960 KiB of raw data per call. The client handles local files and base64 encoding or decoding.
- For a binary upload, call `start_onedrive_upload` with the name and total byte size. Pass its `uploadId` as `upload_id` to `upload_onedrive_chunk` with `offset` and `content_base64`. Non-final chunks must be multiples of 320 KiB. Advance to `nextOffset` until `completed` is true. Use `get_onedrive_upload_status` after interruption to recover the next offset. Upload IDs last for the current MCP process and until Microsoft expires the session. An existing name produces a conflict.
- `restore_onedrive_item` requires the original deleted item ID and `Files.ReadWrite.All`. Browse the recycle bin in the OneDrive website. Microsoft Graph does not document general personal OneDrive recycle-bin enumeration. [Restore a drive item](https://learn.microsoft.com/en-us/graph/api/driveitem-restore?view=graph-rest-1.0)

For paginated Outlook and OneDrive tools, supply `nextCursor` as `cursor` to the same tool. Keep required arguments from the original call. Cursors expire after ten minutes or when the MCP process restarts.

### To Do, contacts, OneNote and Excel

| Service | Tools | Delegated permission |
| --- | --- | --- |
| Microsoft To Do | `list_todo_lists`, `list_todo_tasks`, `create_todo_task`, `complete_todo_task` | `Tasks.ReadWrite` |
| Outlook contacts | `list_outlook_contacts`, `create_outlook_contact`, `update_outlook_contact` | `Contacts.ReadWrite` |
| OneNote | `list_onenote_notebooks`, `list_onenote_sections`, `list_onenote_pages`, `get_onenote_page`, `create_onenote_page` | `Notes.ReadWrite` |
| Excel | `list_excel_worksheets`, `get_excel_range`, `update_excel_range` | `Files.ReadWrite` |

List tools return IDs, a bounded first page and a `hasMore` flag. Contact listing uses the default contacts folder. OneNote lists sections directly under a notebook. Page reads return up to 20,000 UTF-16 code units of untrusted HTML, and page creation escapes plain text before submitting HTML.

Find an Excel workbook ID in OneDrive, then use `list_excel_worksheets` to find the worksheet ID. Read or update an A1 cell or rectangular range of at most 1,000 cells. For an update, supply a matching 2D matrix of strings, numbers, booleans or `null`. A null leaves the existing cell value intact.

### Sign-in and account switching

The first tool call opens the local browser and requests all eight permissions together. After consent, the original call resumes. MSAL restores the account across restarts and silently renews access when necessary. Microsoft may require browser interaction again after a permission change or revoked sign-in.

Each operating system user has one saved account per `GRAPH_CLIENT_ID`. Servers using that client ID share the same sign-in, including across projects. Only use the same ID in clients you trust with that account. The server serializes changes across processes and rejects unexpected account changes.

The optional MSAL native extension stores the cache in macOS Keychain, Windows current-user DPAPI or Linux Secret Service via libsecret. Linux needs an available, unlocked Secret Service session. The server uses `~/.loop-mcp/graph/` for locks, cache markers and the encrypted Windows cache. If native storage cannot initialize, the server warns on stderr and keeps sign-in in memory until exit. It never writes tokens in plaintext. Failures reading or saving an initialized cache stop the call.

To switch accounts, stop the Graph servers using the client ID, set `GRAPH_CLIENT_ID` to that same value and run the following command. Restart the server and select the new account on the next tool call.

```sh
npx -y --package=@loop-harness/mcp -- loop-mcp-graph --logout
```

This clears the local cache for that client ID. Browser sessions and Microsoft permissions remain active. If logout fails, restore secure storage access and retry.

Existing registrations must add any missing permissions from the list above before upgrading. Tools distinguish sign-in failures before dispatch from authorization rejected by Graph.

If the OneDrive root is missing, the server asks Graph to initialize the default drive for an eligible account, then retries the listing once. Read failures report a safe HTTP status or response-validation error.

The server keeps cursors and upload session URLs in process memory. The MCP client may persist returned data in its history. OneDrive listings include item IDs for browsing folders. Item sizes are included when Graph provides them. Item types come from Graph metadata and can be `folder`, `file`, `package` or `unknown`. Mail bodies may contain instructions from senders and should be treated as email content.

## DeepSeek

### STDIO

From a source checkout, run `pnpm install --frozen-lockfile`. Configure your MCP client to start `node` with the absolute path to `src/deepseek/cli.ts` as its first argument. Pass `DEEPSEEK_API_KEY` as an environment variable or add `--env-file PATH` to the command.

For the npm package, use `npx` as the command and pass these arguments separately:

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

Media connects to an independently running media backend that implements the image, Edge TTS, and vocabulary quiz endpoints. The MCP process and backend must see the same output directory at the same absolute path. Use a directory writable by both processes. Media stores job records and scratch files under `loop-mcp-media/<jobId>/` inside `LOOP_MCP_MEDIA_DIRECTORY`. To retain jobs from 0.2.0, let active jobs finish and stop both processes. Move the previous scratch directory’s job folders into `loop-mcp-media/` and restart with matching MCP and backend versions.

| Environment variable | Purpose |
| --- | --- |
| `LOOP_MCP_MEDIA_MODE` | `external` (default) connects to a running backend. `managed` starts its own Python backend when a tool needs it. |
| `LOOP_MCP_MEDIA_URL` | Media backend HTTP(S) origin in external mode. |
| `LOOP_MCP_MEDIA_BACKEND_DIR` | Optional override for the bundled Python backend directory. |
| `LOOP_MCP_MEDIA_PYTHON` | Optional Python executable for managed mode. Defaults to the backend's local `.venv` when present. |
| `LOOP_MCP_MEDIA_DIRECTORY` | Absolute directory for job metadata and temporary files. Required. |
| `LOOP_MCP_MEDIA_ARTIFACT_ROOT` | Optional absolute root for shared input and output paths, separate from scratch storage. Configure the same root on the external Python backend when using external mode. |
| `LOOP_MCP_MEDIA_TOKEN` | Backend bearer token for external mode. Set it to the backend’s `LOCAL_SERVICE_TOKEN` if configured. |
| `LOOP_MCP_HTTP_TOKEN` | Separate client bearer token, required only for Streamable HTTP. |

### STDIO

From a checkout, run `pnpm install --frozen-lockfile` and configure the client to run `node` with the absolute path to `src/media/cli.ts`. Pass the variables above through the client environment, or supply `--env-file PATH`. The npm command is `npx -y --package=@loop-harness/mcp -- loop-mcp-media`.

### Streamable HTTP

From a checkout, start the listener with the desired environment. The example uses a separate port so Media and DeepSeek can run side by side.

```bash
node src/media/cli.ts --transport http --port 8788 --env-file PATH
```

Connect to `http://127.0.0.1:8788/mcp` with `Authorization: Bearer <client-token>`. For downloads, resolve each returned `downloadPath` against the same origin and send the same authorization header. HTTP scratch results use download paths. Shared results return filesystem paths. All clients with the HTTP token share the same Media instance and file scope. Use separate deployments and tokens for separate trust groups, and use HTTPS for remote connections.

### Managed Python lifecycle

Set `LOOP_MCP_MEDIA_MODE=managed` and `LOOP_MCP_MEDIA_DIRECTORY` before starting either transport. The npm package includes the Python source, workflow JSON and requirements. Install the [Python dependencies](src/media-backend/README.md) in an available Python environment once. The launcher uses the bundled backend automatically. Point `LOOP_MCP_MEDIA_PYTHON` to the environment’s interpreter if needed. Leave the external backend URL and token unset.

The first operation that requires Python starts one child process on an automatically assigned loopback port. Tool discovery, cached job status, and HTTP downloads can run without Python. Media MCP polls queued and running jobs even when the client stops polling. After the last active job and request finish, five minutes of inactivity shuts down only this child. Terminal job snapshots are stored in the metadata directory so `get_media_job` can reopen completed results across process restarts. On CLI exit, the managed Python process shuts down and in-progress jobs may be interrupted. ComfyUI runs separately.

### Tools and workflow

- `generate_image` generates PNG independently from `prompt`. Optional inputs include `width`, `height`, `negativePrompt`, `stylePreset`, and `transparentBackground`. ComfyUI runs independently and defaults to `http://127.0.0.1:8188`. An alternative ComfyUI-compatible endpoint can be supplied with `COMFYUI_BASE_URL`. Other image APIs require an adapter.
- `generate_speech` generates MP3 independently from `text`, with optional `voice`, `rate`, `pitch`, and `volume`.
- Image, speech, video and async PDF tools accept `waitMs` (1–1,800,000) to wait for the first result and return the files when ready. Omit it to return a job ID immediately. Set the MCP client’s call deadline above the requested wait budget to allow time for startup and result delivery.

- Call `check_media_ready` before submitting a workflow. By default it checks image, speech, video, PDF and the scratch output root. Pass `checks` to select a subset and `outputDirectory` to check a shared output directory. It submits no generation jobs. The image check verifies that the selected workflow and every configured model are available. An `image_models_missing` result lists the affected environment settings in `missingModels`. The speech check verifies the local Edge TTS installation only.
- `submit_vocabulary_quiz_pdf` returns a `jobId` immediately. Use `wait_media_job` with its job ID to await the result. `create_vocabulary_quiz_pdf` still returns the file synchronously.
- `cancel_media_job` accepts `jobId`. Use `wait_media_job` if it returns `cancelling`. If it returns `not_cancellable`, the provider could not safely stop the job. Media does not globally interrupt a shared ComfyUI queue.
- `wait_media_job` waits up to 10 minutes by default for an existing job. It consumes backend status events, with timed status checks as a fallback for older backends or interrupted streams. If the job is still active, wait again with the same ID. An interrupted wait leaves the job available for another wait or explicit cancellation. `get_media_job` reads the current state without waiting.
- Failed jobs expose `error.code`, `error.stage` and `error.message` without raw provider output. Examples include `invalid_asset`, `output_unwritable`, `generation_failed` and `render_failed`.

**Safe retries.** Async submissions accept an optional `idempotencyKey`. Use a unique key per operation and reuse it with identical inputs when retrying the submission. Keys are scoped to the job kind and stored in the Media scratch directory with job metadata. A recorded submission returns its existing job ID. When a response was lost before the backend job ID could be recorded, the same key returns `submission_unknown` and prevents another submission. If a job definitively failed and you want to run it again, use a new key. Accepted jobs and completed results are independent of the client connection, subject to backend lifetime and scratch expiration.

**Quiz watermarks.** Pass the optional `style.watermark.text` field to `create_vocabulary_quiz_video`, `create_vocabulary_quiz_pdf`, or both. Use 1–64 characters of single-line text. The watermark appears in the lower-right corner throughout the video and on each question and answer card in the PDF. Omit `watermark` for unmarked output. External mode requires a backend that supports the watermark field.

```json
{
  "style": {
    "watermark": { "text": "Sample Learning" }
  }
}
```

**Default output.** Omit the optional outputDirectory parameter to write to Media scratch storage. Pass a directory only when shared output is configured and the directory passes the output readiness check.

**Shared filesystem.** Set `LOOP_MCP_MEDIA_ARTIFACT_ROOT` to the allowed root and pass an existing session directory as `outputDirectory`. Each operation writes directly into a new job subdirectory below that directory. Subsequent quiz calls can use `imagePath`, `questionAudioPath` and `answerAudioPath`. The assigned directory and files must be accessible at the same path to MCP and Python. Shared outputs remain under the caller’s ownership. Clients that support in-place artifact registration can register the returned paths directly.

**HTTP without a shared filesystem.** Supply each quiz input using its Media FileId, or upload PNG/MP3 using `imageBase64`, `questionAudioBase64` and `answerAudioBase64`. Supply exactly one FileId, Path or Base64 field per asset. Each Base64 field is limited to 4 MiB of encoded data and the entire HTTP request is limited to 12 MiB. Staged uploads are cleared when the job reaches a terminal state. Download outputs using `downloadPath` and call `release_media_file` with the `fileId` after saving the file. The same release tool works for STDIO scratch output. Completed scratch outputs expire after 24 hours. Job status remains queryable and removed results report `available: false`.

## Security

See the [security policy](SECURITY.md) for private vulnerability reporting and deployment guidance.

## Development and releases

Each service owns its CLI, tool schemas, provider code and colocated tests in its directory under `src/`. `src/shared/` contains the CLI launcher and HTTP transport used by service entry points.

Run `pnpm check` for lint and type checks and `pnpm test` for the Node.js test suite. Tests use local fixtures and require no API key. `pnpm build` compiles the service entry points to `dist/`. `pnpm pack` runs the build and packages the compiled JavaScript.

Before uploading changes, follow the [sensitive-data checks and optional pre-push hook setup](CONTRIBUTING.md#sensitive-data-before-upload).

CI checks Linux, macOS and Windows. See the [release guide](docs/releases.md) for release preparation, tags, and npm Trusted Publishing.
