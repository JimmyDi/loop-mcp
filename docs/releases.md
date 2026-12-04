# Release documentation and changelog

Loop MCP publishes stable versions of `@loop-harness/mcp` to the [npm registry](https://www.npmjs.com/package/@loop-harness/mcp).
The package version and dated changelog section define the candidate release.

## Prepare a version

1. Set the stable version in [`package.json`](../package.json).
2. In [`CHANGELOG.md`](../CHANGELOG.md), move the release notes into a new
   `## [X.Y.Z] - YYYY-MM-DD` section directly below `## [Unreleased]`. Leave `Unreleased`
   empty and use the exact package version in the dated heading. Keep previous release entries
   unchanged.
3. Run the [local preflight](#verification), complete the
   [sensitive-data review](../CONTRIBUTING.md#sensitive-data-before-upload), and merge the
   release preparation into `master`.

## Publication

### npm Trusted Publishing

For a new package, complete npm's [initial publication for a scoped public package](https://docs.npmjs.com/creating-and-publishing-scoped-public-packages/).
In the npm package settings, add a [GitHub Actions trusted publisher](https://docs.npmjs.com/trusted-publishers/#for-github-actions)
with these values.

| Setting | Value |
| --- | --- |
| Organization or user | `JimmyDi` |
| Repository | `loop-mcp` |
| Workflow filename | `release.yml` |
| Environment name | Leave blank |
| Allowed actions | Enable direct publishing with `npm publish` |

### Tag and publish

From the merged release commit, create and push its version tag. The
[release workflow](../.github/workflows/release.yml) accepts a stable `vX.Y.Z` tag that matches
`package.json` and points to a commit on `master`.

```bash
version=$(node -p 'require("./package.json").version')
git tag -a "v$version" -m "Release v$version" && git push origin "refs/tags/v$version"
```

The workflow verifies the tag and changelog, runs the checks across Linux, macOS, and Windows,
and checks the media backend separately. CI scans the Linux tarball before uploading it. After
all checks pass, the publish job downloads that tarball and publishes it to npm with provenance.
Only the publish job has `id-token: write`, which lets npm authenticate it through GitHub OIDC.

## Verification

Run this preflight from the repository root with Node.js 24 and the pnpm version pinned in
`package.json`. Packing builds the package. The tarball verifier checks package contents,
installs the tarball in a temporary directory, and checks both CLI entry points over MCP.

```bash
pnpm install --frozen-lockfile
pnpm check
pnpm test
pnpm pack
version=$(node -p 'require("./package.json").version')
node scripts/verify-pack.js "loop-harness-mcp-$version.tgz"
GITHUB_REF_NAME="v$version" node scripts/verify-release.js
```

After the **Release** run succeeds in GitHub Actions, confirm that npm serves the version
from the release commit.

```bash
version=$(node -p 'require("./package.json").version')
npm view "@loop-harness/mcp@$version" version
```

If publishing fails, check whether npm already has the version before rerunning the workflow.
For an authentication failure, check the exact repository and workflow filename in npm's
Trusted Publishing settings and confirm that direct publishing is enabled.
