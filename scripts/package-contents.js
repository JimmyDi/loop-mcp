import { list } from "tar";
import manifest from "../package.json" with { type: "json" };

const publicFiles = ["package.json", "README.md", "LICENSE"];
const modules = [
  "deepseek/cli",
  "deepseek/client",
  "deepseek/files",
  "deepseek/server",
  "deepseek/tts",
  "deepseek/types",
  "graph/auth",
  "graph/auth-cache",
  "graph/browser",
  "graph/calendar",
  "graph/calendar-options",
  "graph/cli",
  "graph/client",
  "graph/contacts",
  "graph/excel",
  "graph/mail",
  "graph/mail-attachments",
  "graph/mailbox",
  "graph/onedrive",
  "graph/onedrive-management",
  "graph/onedrive-transfer",
  "graph/onenote",
  "graph/paging",
  "graph/request",
  "graph/schemas",
  "graph/server",
  "graph/todo",
  "graph/tool-result",
  "media/backend-manager",
  "media/backend-process",
  "media/cli",
  "media/client",
  "media/files",
  "media/idempotency",
  "media/job-events",
  "media/jobs",
  "media/schemas",
  "media/server",
  "media/shared-paths",
  "media/types",
  "shared/cli",
  "shared/http",
  "shared/types",
];
export const backendFiles = manifest.files.filter((name) => name.startsWith("src/media-backend/"));
const requiredFiles = new Set([
  ...backendFiles.map((name) => `package/${name}`),
  ...publicFiles.map((name) => `package/${name}`),
  ...modules.map((name) => `package/dist/${name}.js`),
]);
const allowedFiles = new Set([
  ...requiredFiles,
  ...modules.map((name) => `package/dist/${name}.d.ts`),
]);
const allowedDirectories = new Set([
  "package",
  "package/dist",
  ...modules.map((name) => `package/dist/${name.split("/")[0]}`),
]);
for (const name of backendFiles) {
  const parts = ["package", ...name.split("/")];
  parts.pop();
  while (parts.length) {
    allowedDirectories.add(parts.join("/"));
    parts.pop();
  }
}
const sourceLocation =
  /(?:\/\/|\/\*)\s*[#@]\s*(?:sourceMappingURL|sourceURL)\s*=|(?:["']sourcesContent["']|\bsourcesContent)\s*:/;
const maxCodeBytes = 8 * 1024 * 1024;

export const verifyPackageContents = async (file) => {
  const seen = new Set();
  const findings = new Set();
  try {
    await list({
      file,
      strict: true,
      onReadEntry: (entry) => {
        const name = entry.type === "Directory" ? entry.path.replace(/\/$/, "") : entry.path;
        if (seen.has(name)) findings.add("Duplicate package entry.");
        seen.add(name);
        if (entry.type === "Directory" && allowedDirectories.has(name)) return;
        if (entry.type !== "File" || !allowedFiles.has(name)) {
          findings.add("Unexpected entry in npm package.");
          return;
        }
        if (!name.endsWith(".js") && !name.endsWith(".d.ts")) return;
        if (entry.size > maxCodeBytes) {
          findings.add("Compiled package file exceeds the verification limit.");
          return;
        }
        const chunks = [];
        entry.on("data", (chunk) => chunks.push(chunk));
        entry.on("end", () => {
          if (sourceLocation.test(Buffer.concat(chunks).toString("utf8"))) {
            findings.add(`Source map or source-location data in ${name}.`);
          }
        });
      },
    });
  } catch {
    throw new Error("Could not read the npm package archive safely.");
  }
  if (Array.from(requiredFiles).some((name) => !seen.has(name))) {
    findings.add("Required package file is missing.");
  }
  if (findings.size) throw new Error(Array.from(findings).join("\n"));
};
