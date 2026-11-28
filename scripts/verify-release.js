import { readFileSync } from "node:fs";

const version = JSON.parse(readFileSync("package.json", "utf8")).version;
const tag = process.env.GITHUB_REF_NAME;
if (!/^v[0-9]+\.[0-9]+\.[0-9]+$/.test(tag ?? "") || tag.slice(1) !== version) {
  throw new Error("Push a stable tag matching the package version.");
}
const changelog = readFileSync("CHANGELOG.md", "utf8");
const released = changelog.match(
  /^## \[Unreleased\]\s+## \[([^\]]+)\] - [0-9]{4}-[0-9]{2}-[0-9]{2}$/m,
);
if (released?.[1] !== version)
  throw new Error("Add current release notes below an empty Unreleased section.");
