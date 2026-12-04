import { spawnSync } from "node:child_process";
import {
  highRiskPath,
  inspectContent,
  publicCommitEmail,
  safePath,
  sensitiveText,
} from "./sensitive-content.js";

export const root = new URL("../", import.meta.url);
export const gitEnv = { ...process.env, GIT_NO_REPLACE_OBJECTS: "1" };
const oidPattern = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const zero = /^0+$/;

const runGit = (args) =>
  spawnSync("git", args, {
    cwd: root,
    env: gitEnv,
    maxBuffer: 64 * 1024 * 1024,
  });

const git = (...args) => {
  const result = runGit(args);
  if (result.status !== 0) throw new Error("Git data unavailable for sensitive-data scan");
  return result.stdout;
};

const gitText = (...args) => git(...args).toString("utf8");

const rev = (name) => ["rev-parse", "--verify", "--end-of-options", `${name}^{commit}`];
export const commitOid = (name) => {
  const oid = gitText(...rev(name)).trim();
  if (!oidPattern.test(oid)) throw new Error("Invalid commit identifier");
  return oid;
};

export const requireFullHistory = () => {
  if (gitText("rev-parse", "--is-shallow-repository").trim() !== "false") {
    throw new Error("Sensitive-data history scan requires a complete Git checkout.");
  }
};

const advertisedCommits = (url) => {
  const refs = gitText("ls-remote", "--refs", "--", url).trim().split("\n");
  const commits = new Set();
  for (const ref of refs) {
    const [oid] = ref.split("\t");
    if (!oidPattern.test(oid)) continue;
    // Refs absent from this clone cannot be used as Git revision exclusions.
    const result = runGit(rev(oid));
    if (result.status === 0) commits.add(`^${result.stdout.toString("utf8").trim()}`);
  }
  return [...commits];
};

export const pushRanges = (input, remoteUrl) => {
  const ranges = [];
  let published;
  for (const line of input.trim().split("\n").filter(Boolean)) {
    const fields = line.trim().split(/\s+/);
    const [, head, , base] = fields;
    if (fields.length !== 4 || !oidPattern.test(head) || !oidPattern.test(base)) {
      throw new Error("Invalid pre-push ref data");
    }
    if (zero.test(head)) continue;
    if (zero.test(base) && !published) published = advertisedCommits(remoteUrl);
    const exclusions = zero.test(base) ? (published ?? []) : [`^${commitOid(base)}`];
    ranges.push([commitOid(head), ...exclusions]);
  }
  return ranges;
};

const inspectChanges = (commit, parent) => {
  const raw = gitText(
    "diff-tree",
    "--root",
    "--raw",
    "--no-abbrev",
    "--no-commit-id",
    "--no-renames",
    "-r",
    "-z",
    ...(parent ? [parent, commit] : [commit]),
    "--",
  );
  const fields = raw.split("\0");
  const findings = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [oldMode, mode, before, after] = fields[i].split(" ");
    if (!oidPattern.test(after)) throw new Error("Invalid Git tree entry");
    if (zero.test(after)) continue;
    const path = fields[i + 1];
    if (highRiskPath(path) || sensitiveText(path, "").size) {
      findings.push("Sensitive filename at [redacted path]");
    } else if (mode === "160000") {
      findings.push(`Unverifiable Git submodule at ${safePath(path)}`);
    } else {
      const previous =
        !zero.test(before) && oldMode !== ":160000" ? git("cat-file", "blob", before) : undefined;
      findings.push(...inspectContent(path, git("cat-file", "blob", after), previous));
    }
  }
  return findings;
};

export const historyRows = (range) =>
  gitText("rev-list", "--parents", ...range, "--")
    .trim()
    .split("\n")
    .filter(Boolean);

export const inspectCommit = (commit, parent) => {
  const [author, committer, message] = gitText(
    "show",
    "-s",
    "--format=%ae%x00%ce%x00%B",
    commit,
  ).split("\0");
  const findings = inspectChanges(commit, parent);
  if (!publicCommitEmail(author)) findings.push("Author email is not public no-reply");
  if (!publicCommitEmail(committer)) findings.push("Committer email is not public no-reply");
  if (sensitiveText(message, "").size) findings.push("Sensitive commit message");
  return { message, findings: findings.map((item) => `${item} in ${commit}`) };
};
