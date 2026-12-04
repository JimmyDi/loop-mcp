# Changelog

## [Unreleased]

### Breaking Changes

- Replace the implicit DeepSeek launcher with the explicit `loop-mcp-deepseek` command. Update npm-based launch configurations to use `npx -y --package=@loop-harness/mcp -- loop-mcp-deepseek` and source-based configurations to use `src/deepseek/cli.ts`. The MCP handshake name is now `loop-mcp-deepseek`.

### Added

- Reserve the `loop-mcp-media` command for the upcoming Media MCP server.
- Repository: scan outgoing commits for secrets and personal information in CI and through an optional local pre-push hook, and verify the npm tarball against a file allowlist and scan it for secrets, personal information, and source-location directives before upload.

## [0.1.1] - 2026-11-29

### Fixed

- Report the installed package version during the MCP handshake.

## [0.1.0] - 2026-11-28

### Added

- Expose DeepSeek Search, Fetch, OCR, ASR and WebSocket TTS over STDIO and Streamable HTTP.
