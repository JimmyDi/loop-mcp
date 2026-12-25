# Changelog

## [Unreleased]

### Changed

- Loop MCP now ships under the Apache License 2.0.

## [0.7.4] - 2026-12-23

### Added

- Graph MCP: reuse Microsoft sign-in across restarts with secure operating system storage and silent renewal. To change accounts, stop the server and run `loop-mcp-graph --logout` with the same `GRAPH_CLIENT_ID`. See [sign-in and account switching](README.md#sign-in-and-account-switching).

## [0.7.3] - 2026-12-13

### Breaking Changes

- Graph MCP: add delegated Mail.Send, Files.ReadWrite.All, Tasks.ReadWrite, Contacts.ReadWrite, and Notes.ReadWrite permissions to the shared sign-in. Existing registrations must add them before upgrading. See [Graph setup](README.md#microsoft-graph).

### Added

- Graph MCP: send an existing Outlook draft by message ID using the new send_mail_draft tool.
- Graph MCP: list and complete Microsoft To Do tasks, create and update Outlook contacts, browse and create OneNote pages, and read and update Excel worksheet ranges.
- Graph MCP: browse Outlook mail folders, search and page through messages, manage file attachments, reply, forward, move messages, and set read status.
- Graph MCP: browse Outlook calendars, inspect calendar availability, and manage invitations, recurring events, locations, and reminders.
- Graph MCP: search and page through OneDrive, download binary ranges, upload binary files in resumable chunks, move and copy items, create sharing links, and restore deleted items by ID.

### Fixed

- Graph MCP: classify OneDrive folders from local or remote item metadata, including Personal Vault when Graph identifies it as a remote folder.

## [0.7.2] - 2026-12-13

### Fixed

- Graph MCP: initialize an eligible user’s default OneDrive when a root listing returns 404, and report safe HTTP or response-validation errors for reads.

## [0.7.1] - 2026-12-13

### Breaking Changes

- Graph MCP: authorize mail, calendar, and OneDrive together on first use. Existing mail-only users must add the three delegated read/write permissions listed in the [Graph setup guide](README.md#microsoft-graph).

### Fixed

- Graph MCP: accept calendar times with minute precision and a UTC offset in list, create, and update tools.
- Graph MCP: list OneDrive items even when Graph omits their size.
- Graph MCP: report sign-in failures separately from authorization rejected by Microsoft Graph.

## [0.7.0] - 2026-12-13

### Added

- Graph MCP: read Outlook message bodies, create or edit drafts, and delete messages.
- Graph MCP: list, create, update, or delete Outlook calendar events.
- Graph MCP: browse OneDrive, create folders and UTF-8 text files, rename or delete items, and replace text file content.
- Graph MCP: request the delegated permission for each tool on demand through the existing browser sign-in flow.

## [0.6.0] - 2026-12-13

### Added

- Add the standalone Microsoft Graph STDIO CLI to list recent Outlook mail subjects and received times with on-demand browser sign-in.

## [0.5.1] - 2026-12-06

### Fixed

- Media MCP: clarify that omitting the output directory uses scratch storage and that explicit directories require a configured shared artifact root.

## [0.5.0] - 2026-12-06

### Added

- Media MCP: allow up to 30 minutes per wait for image, speech, video and PDF jobs. Waiting on an existing job defaults to 10 minutes.

## [0.4.1] - 2026-12-05

### Fixed

- Media MCP: restore FLUX image submission and report missing ComfyUI models during the readiness check.

## [0.4.0] - 2026-12-05

### Breaking Changes

- Media MCP: failed `get_media_job` results now return an error object. Read `error.message` for display and `error.code` and `error.stage` for handling.

### Added

- Media MCP: optionally add a text watermark to vocabulary quiz videos and PDF cards through `style.watermark.text`.
- Media MCP: check generation dependencies and output access, cancel active jobs, and submit asynchronous quiz PDFs without changing the synchronous PDF tool.
- Media MCP: reuse async job submissions with an idempotency key and report structured job failures.

### Fixed

- Media backend: allow vocabulary quiz jobs to read staged HTTP uploads in the scratch output directory.

## [0.3.0] - 2026-12-05

### Breaking Changes

- Media MCP: rename the scratch directory to `loop-mcp-media/`. To retain existing job IDs, move the previous scratch directory’s job folders into the new directory before restarting. See [Media setup](README.md#media).

### Added

- Media MCP: bundle the Python backend and workflow definitions in the npm package. Managed mode discovers the bundled backend automatically.
- Media MCP: generate files directly in a caller-supplied shared artifact directory and reuse shared paths as quiz inputs. Remote clients can upload quiz inputs, release downloaded scratch files, and rely on expiration of unclaimed scratch results.

## [0.2.0] - 2026-12-04

### Breaking Changes

- Replace the implicit DeepSeek launcher with the explicit `loop-mcp-deepseek` command. Update npm-based launch configurations to use `npx -y --package=@loop-harness/mcp -- loop-mcp-deepseek` and source-based configurations to use `src/deepseek/cli.ts`. The MCP handshake name is now `loop-mcp-deepseek`.

### Added

- Add the `loop-mcp-media` server over STDIO and Streamable HTTP, with image and speech generation, vocabulary quiz video and PDF rendering, job status, and authenticated HTTP file downloads.
- Add a standalone Python media backend with external ComfyUI support, Edge TTS, and vocabulary quiz video and PDF rendering. Media MCP can start the backend on demand, stop it after five idle minutes, and recover completed job results from disk.
- Repository: scan outgoing commits for secrets and personal information in CI and through an optional local pre-push hook, and verify the npm tarball against a file allowlist and scan it for secrets, personal information, and source-location directives before upload.

## [0.1.1] - 2026-11-29

### Fixed

- Report the installed package version during the MCP handshake.

## [0.1.0] - 2026-11-28

### Added

- Expose DeepSeek Search, Fetch, OCR, ASR and WebSocket TTS over STDIO and Streamable HTTP.
