# Contributing to Loop MCP

## Sensitive data before upload

Use synthetic examples and public identities. Set Git Author and Committer names to your public handle and use the exact no-reply address shown in your GitHub email settings. GitHub's no-reply web commit and bot addresses are accepted. Local settings are per clone.

```bash
git config --local user.name "YOUR_PUBLIC_HANDLE"
git config --local user.email "12345+YOUR_PUBLIC_HANDLE@users.noreply.github.com"
```

Install Gitleaks v8 (CI pins v8.24.2) and run this check in a complete clone before the first push:

```bash
pnpm check:sensitive --range origin/master HEAD
```

Use the intended target ref in place of `origin/master` if it differs. The check scans outgoing commits, including intermediate versions, raw Author and Committer addresses, commit messages, sensitive file paths, and metadata in changed PNG, JPEG and WebP files. The check requires a working Gitleaks executable and fails if it cannot complete. Removing a sensitive file in the final commit still leaves any earlier outgoing commit subject to the gate.

To run the same check automatically before each push, enable the optional hook:

```bash
git config --local core.hooksPath .githooks
```

If you already use custom hooks, invoke the repository's pre-push hook from your existing setup and forward its arguments and standard input. For a new ref the hook checks the receiving remote's advertised tips so it can exclude commits already present there. It checks all reachable commits if none of those tips are available locally.

Review staged and untracked files that you intend to commit, the full outgoing change, PR title/body, and attachments locally. Check screenshots visually and inspect archive contents, generated files and other opaque binaries. Review personal names, phone numbers, addresses, real customer/task data and private infrastructure manually. The automated checks cannot decide whether arbitrary text or an image depicts private information. Resolve all findings and any gaps before uploading. Report only the category and a safe relative location, with sensitive path portions redacted.

The repository's **Sensitive data** CI job runs on PRs and direct pushes to `master`. The release workflow scans the verified npm tarball after unpacking it and before uploading it. GitHub Secret Scanning, Push Protection, and a required **Sensitive data** status check are configured separately by a repository administrator. CI starts after GitHub has received the commits.
