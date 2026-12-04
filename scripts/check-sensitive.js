import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inspectDirectory } from "./sensitive-content.js";
import {
  commitOid,
  historyRows,
  inspectCommit,
  pushRanges,
  requireFullHistory,
  root,
} from "./sensitive-history.js";
import { scanSecrets } from "./sensitive-secrets.js";

const report = (findings) => {
  if (!findings.length) return;
  for (const finding of findings) console.error(finding);
  process.exitCode = 1;
};

const scanHistory = (ranges) => {
  const checked = new Set();
  const messages = [];
  for (const range of ranges) {
    const rows = historyRows(range);
    if (!rows.length) continue;
    if (
      scanSecrets([
        "git",
        `--log-opts=--full-history --diff-merges=first-parent ${range.join(" ")}`,
        ".",
      ])
    ) {
      report(["Gitleaks flagged the outgoing commit range."]);
    }
    for (const row of rows) {
      const [commit, parent] = row.split(" ");
      if (checked.has(commit)) continue;
      checked.add(commit);
      const { findings, message } = inspectCommit(commit, parent);
      report(findings);
      messages.push(message);
    }
  }
  if (messages.length && scanSecrets(["stdin"], messages.join("\n\n"))) {
    report(["Gitleaks flagged outgoing commit messages."]);
  }
};

const scanArtifacts = (arg) => {
  const cwd = realpathSync(fileURLToPath(root));
  const input = resolve(cwd, arg);
  if (isAbsolute(arg) || !lstatSync(input).isDirectory())
    throw new Error("Invalid artifact directory");
  const path = relative(cwd, realpathSync(input));
  if (!path || path.startsWith("..") || isAbsolute(path))
    throw new Error("Invalid artifact directory");
  report(inspectDirectory(input));
  if (scanSecrets(["dir", `./${path}`])) report(["Gitleaks flagged publication artifacts."]);
};

const main = () => {
  const [mode, first, second, ...extra] = process.argv.slice(2);
  if (mode === "--artifacts" && first && !second) {
    scanArtifacts(first);
    return;
  }
  if ((mode === "--range" || mode === "--pre-push") && first && second && !extra.length) {
    requireFullHistory();
    scanHistory(
      mode === "--range"
        ? [[commitOid(second), `^${commitOid(first)}`]]
        : pushRanges(readFileSync(0, "utf8"), second),
    );
    return;
  }
  throw new Error("Usage: pnpm check:sensitive --range <base> <head> | --artifacts <directory>");
};

try {
  main();
  if (!process.exitCode) console.log("Sensitive-data scan passed for the requested scope.");
} catch (error) {
  const message = error instanceof Error ? error.message : "";
  // Child-process and filesystem errors can contain private paths or credentials.
  report([
    /^(?:Gitleaks unavailable|Sensitive-data history scan|Git data unavailable|Usage:)/.test(
      message,
    )
      ? message
      : "Sensitive-data scan could not verify the requested input.",
  ]);
}
