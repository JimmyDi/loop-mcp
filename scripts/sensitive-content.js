import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { imageMetadata } from "./sensitive-image.js";

const decoder = new TextDecoder("utf-8", { fatal: true });
const emailPattern = /(?<![\w.%+-])[\w.%+-]{1,64}@[\w.-]{1,253}\.[a-z]{2,63}\b/gi;
const homePathPattern =
  /(?:\/(?:Users|home)\/|\b[a-z]:(?:\\+|\/)Users(?:\\+|\/))([\p{L}\p{N}_.-]+)(?=[/\\\s"'\x60]|$)/giu;
const exampleUsers = new Set(["example", "fixture", "placeholder", "test-user", "synthetic-user"]);
const licenseFiles = new Set(["LICENSE", "THIRD_PARTY_LICENSES.md"]);

export const publicCommitEmail = (email) =>
  /^(?:(?:\d+\+)?[\w-]+(?:\[bot\])?@users\.noreply\.github\.com|noreply@github\.com)$/i.test(email);

const exampleEmail = (email) =>
  publicCommitEmail(email) ||
  /@(?:[\w-]+\.)*(?:example\.(?:com|net|org)|[\w-]+\.(?:test|invalid|example))$/i.test(email);

export const highRiskPath = (path) =>
  path
    .split("/")
    .some(
      (part) =>
        /^(?:\.loop|\.DS_Store)$/i.test(part) ||
        (/^\.env(?:$|\.)/i.test(part) && part !== ".env.example") ||
        /\.(?:log|tgz|sqlite3?(?:-wal|-shm)?|db|pem|key|p12|pfx)$/i.test(part),
    );

export const sensitiveText = (text, path) => {
  const matches = new Map();
  let lineNumber = 0;
  for (const line of text.split("\n")) {
    lineNumber += 1;
    for (const [value, user] of line.matchAll(homePathPattern)) {
      if (!exampleUsers.has(user.toLowerCase())) matches.set(`home path:${value}`, lineNumber);
    }
    if (licenseFiles.has(path)) continue;
    for (const [email] of line.matchAll(emailPattern)) {
      if (!exampleEmail(email) && !/@\d+x\.(?:png|webp|jpe?g)$/i.test(email)) {
        matches.set(`email:${email.toLowerCase()}`, lineNumber);
      }
    }
  }
  return matches;
};

export const safePath = (path) =>
  /^[\w./ -]+$/.test(path) && !sensitiveText(path, "").size && !highRiskPath(path)
    ? path
    : "[redacted path]";

const decodeText = (data) => {
  if (data.includes(0)) return "";
  try {
    return decoder.decode(data);
  } catch {
    return "";
  }
};

export const inspectContent = (path, data, previous) => {
  const location = safePath(path);
  const findings = [];
  try {
    if (imageMetadata(path, data)) findings.push(`Image metadata at ${location}`);
  } catch {
    findings.push(`Unverifiable image at ${location}`);
  }
  const prior = previous ? sensitiveText(decodeText(previous), path) : new Map();
  for (const [key, line] of sensitiveText(decodeText(data), path)) {
    if (!prior.has(key)) findings.push(`${key.split(":", 1)[0]} at ${location}:${line}`);
  }
  return findings;
};

export const inspectDirectory = (directory, relative = "") => {
  const findings = [];
  for (const entry of readdirSync(join(directory, relative), { withFileTypes: true })) {
    const path = relative ? `${relative}/${entry.name}` : entry.name;
    if (highRiskPath(path) || sensitiveText(path, "").size) {
      findings.push("Sensitive artifact path at [redacted path]");
    } else if (entry.isDirectory()) {
      findings.push(...inspectDirectory(directory, path));
    } else if (entry.isFile()) {
      findings.push(...inspectContent(path, readFileSync(join(directory, path))));
    } else {
      findings.push(`Unverifiable artifact entry at ${safePath(path)}`);
    }
  }
  return findings;
};
