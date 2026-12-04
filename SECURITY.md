# Security policy

## Reporting a vulnerability

Use [GitHub private vulnerability reporting](https://github.com/JimmyDi/loop-mcp/security/advisories/new) when available. Share the affected version, deployment mode (STDIO or Streamable HTTP), impact, and a minimal reproduction with synthetic data. Keep API keys, bearer tokens, local paths, and customer data out of reports and public issues. If private reporting is unavailable, ask for a private reporting channel in a public issue without including vulnerability details.

## Deployment and data handling

- STDIO runs with the invoking account's filesystem access. Provide only files that you intend to send to the provider when using OCR or ASR.
- Keep Streamable HTTP on a trusted host. Require HTTPS for remote access and use a strong bearer token separate from the provider API key.
- Store secrets in environment variables or a local, ignored env file. Follow the [publication checklist](CONTRIBUTING.md#sensitive-data-before-upload) before submitting code, logs, or attachments.
