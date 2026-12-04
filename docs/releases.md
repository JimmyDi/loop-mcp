# Publishing Loop MCP

This guide covers stable npm releases of [`@loop-harness/mcp`](https://www.npmjs.com/package/@loop-harness/mcp).

## Configure npm Trusted Publishing

For a new package, complete npm's [initial publication for a scoped public package](https://docs.npmjs.com/creating-and-publishing-scoped-public-packages/) before setting up the trusted publisher. For an existing package, open its settings on npm and add a [GitHub Actions trusted publisher](https://docs.npmjs.com/trusted-publishers/#for-github-actions) with these values.

| Setting | Value |
| --- | --- |
| Organization or user | `JimmyDi` |
| Repository | `loop-mcp` |
| Workflow filename | `release.yml` |
| Environment name | Leave blank |
| Allowed actions | Enable direct publishing with `npm publish` |

The [release workflow](../.github/workflows/release.yml) grants `id-token: write` only to the publish job. npm uses that job's GitHub OIDC identity to authenticate the publish and attach provenance to the public package.

## Prepare the release

1. Set the stable version in [`package.json`](../package.json).
2. In [`CHANGELOG.md`](../CHANGELOG.md), move the release notes into a new `## [X.Y.Z] - YYYY-MM-DD` section directly below `## [Unreleased]`. Leave `Unreleased` empty and use the exact package version in the dated heading.
3. Run the preflight from the repository root with Node.js 24 and the pnpm version pinned in `package.json`. The pack step builds the package. The verifier checks the tarball contents, installs it in a temporary directory, and checks both CLI entry points over MCP.

   ```bash
   pnpm install --frozen-lockfile
   pnpm check
   pnpm test
   pnpm pack
   version=$(node -p 'require("./package.json").version')
   node scripts/verify-pack.js "loop-harness-mcp-${version}.tgz"
   GITHUB_REF_NAME="v$version" node scripts/verify-release.js
   ```

4. Follow the [sensitive-data review](../CONTRIBUTING.md#sensitive-data-before-upload), then merge the release preparation into `master`.

## Push the tag and verify publication

From the merged release commit, create and push its version tag. The workflow accepts only a stable `vX.Y.Z` tag that matches the package version and points to a commit on `master`.

```bash
version=$(node -p 'require("./package.json").version')
git tag -a "v$version" -m "Release v$version" && git push origin "refs/tags/v$version"
```

The workflow verifies the tag and changelog, runs the checks across Linux, macOS, and Windows with a separate media backend check, and scans the Linux tarball before uploading it. After the checks pass, the publish job downloads that tarball and publishes it to npm with provenance.

Check the **Release** run in GitHub Actions, then confirm the tagged version is available on npm.

```bash
version=$(node -p 'require("./package.json").version')
npm view "@loop-harness/mcp@$version" version
```

If publishing fails, check whether npm already has the version before rerunning the workflow. For an authentication failure, compare the npm trusted publisher settings with the workflow filename and confirm that direct publishing is enabled.
