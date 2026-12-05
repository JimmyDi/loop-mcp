import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  access,
  link,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  realpath,
  rm,
  rmdir,
  unlink,
  writeFile,
} from "node:fs/promises";
import { dirname, extname, isAbsolute, join } from "node:path";
import { pipeline } from "node:stream/promises";
import type { FileDownload } from "../shared/types.ts";
import { createIdempotency } from "./idempotency.ts";
import { checkedPath, inside } from "./shared-paths.ts";
import type { JobRecord, JobStatus } from "./types.ts";
import {
  fileId,
  fileName,
  isTerminalJob,
  jobId,
  jobRecord,
  jobStatus,
  MediaError,
} from "./types.ts";

const mimeTypes: Record<string, string> = {
  ".png": "image/png",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
  ".pdf": "application/pdf",
};

export const createMediaFiles = async (directory: string, artifactRoot?: string) => {
  if (!isAbsolute(directory)) throw new Error("LOOP_MCP_MEDIA_DIRECTORY must be an absolute path.");
  const storage = join(directory, "loop-mcp-media");
  await mkdir(storage, { recursive: true, mode: 0o700 });
  const root = await realpath(storage);
  if (artifactRoot && !isAbsolute(artifactRoot))
    throw new MediaError("Artifact root must be absolute.");
  const shared = artifactRoot ? await realpath(artifactRoot) : undefined;
  if (shared) await checkedPath(shared, shared, true);
  if (shared && (inside(root, shared) || inside(shared, root)))
    throw new MediaError("Artifact root and Media scratch storage must be separate.");
  const checkOutput = async (directory?: string) => {
    try {
      const parent = directory === undefined ? root : await checkedPath(shared, directory, true);
      await access(parent, constants.W_OK | constants.X_OK);
      return parent;
    } catch {
      throw new MediaError(
        "The output directory must be writable and within the configured media root.",
        "output_unwritable",
        "prepare",
      );
    }
  };
  const allocate = async (directory?: string) => {
    const id = randomUUID();
    const parent = await checkOutput(directory);
    const path = join(parent, id);
    const metadata = join(root, id);
    await mkdir(metadata, { mode: 0o700 });
    if (parent !== root) {
      try {
        await mkdir(path, { mode: 0o700 });
      } catch (error) {
        await rmdir(metadata);
        throw error;
      }
    }
    return { id, path, outputDirectory: parent === root ? undefined : path };
  };
  const readMetadata = async (id: string, name: string): Promise<unknown> => {
    const path = join(root, jobId.parse(id), name);
    try {
      if ((await realpath(path)) !== path) throw new Error("Invalid media job record path.");
      return JSON.parse(await readFile(path, "utf8"));
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
      throw error;
    }
  };
  const readJob = async (id: string) => {
    const record = await readMetadata(id, "job.json");
    return record === undefined ? undefined : jobRecord.parse(record);
  };
  const readJobStatus = async (id: string) => {
    const status = await readMetadata(id, "job-status.json");
    return status === undefined ? undefined : jobStatus.parse(status);
  };
  const writeMetadata = async (id: string, name: string, value: JobRecord | JobStatus) => {
    const folder = join(root, jobId.parse(id));
    const temporary = join(folder, `${randomUUID()}.tmp`);
    try {
      await writeFile(temporary, JSON.stringify(value), { flag: "wx", mode: 0o600 });
      await link(temporary, join(folder, name));
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw error;
    } finally {
      await unlink(temporary).catch((error) => {
        if (error.code !== "ENOENT") throw error;
      });
    }
  };
  const saveJobStatus = async (id: string, status: JobStatus) => {
    if (isTerminalJob(status.status)) await writeMetadata(id, "job-status.json", status);
  };
  const saveJob = async (id: string, record: JobRecord) => {
    if (!(await writeMetadata(id, "job.json", record))) {
      throw new MediaError("The job record already exists.", "job_record_conflict", "submit");
    }
  };
  const resolveFile = async (id: string, outputDirectory?: string) => {
    const [job, name] = fileId.parse(id).split("/");
    const folder = outputDirectory
      ? await checkedPath(shared, outputDirectory, true)
      : join(root, job);
    const path = join(folder, name);
    const actual = await realpath(path);
    if (actual !== path || dirname(actual) !== folder || !(await lstat(actual)).isFile()) {
      throw new Error("Invalid media file path.");
    }
    return actual;
  };
  const describeFile = async (
    id: string,
    name: string,
    local: boolean,
    outputDirectory?: string,
  ) => {
    const ref = [id, name].join("/");
    const path = await resolveFile(ref, outputDirectory).catch((error) => {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
      throw error;
    });
    if (!path) return { fileId: ref, name, available: false };
    return {
      fileId: ref,
      name,
      mimeType: mimeTypes[extname(name)],
      sizeBytes: (await lstat(path)).size,
      ...(local || outputDirectory ? { path } : { downloadPath: "/files/".concat(ref) }),
    };
  };
  const resolveInput = async (
    input: { id?: string; path?: string; base64?: string },
    id: string,
    name: string,
    local: boolean,
  ) => {
    if ([input.id, input.path, input.base64].filter((entry) => entry !== undefined).length !== 1) {
      throw new MediaError("Provide exactly one FileId, Path, or Base64 value per quiz asset.");
    }
    const image = name.endsWith(".png");
    if (input.id)
      return resolveFile(input.id, (await readJob(input.id.split("/")[0]))?.outputDirectory);
    if (input.path) {
      const path = await checkedPath(shared, input.path, false);
      const extensions = image
        ? [".png", ".jpg", ".jpeg", ".webp"]
        : [".mp3", ".wav", ".m4a", ".aac", ".flac"];
      if (!extensions.includes(extname(path).toLowerCase()))
        throw new MediaError("Unsupported quiz asset extension.");
      return path;
    }
    if (local || !input.base64)
      throw new MediaError("Base64 quiz assets are supported over HTTP only.");
    const folder = join(root, id, "inputs");
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const path = join(folder, name);
    const bytes = Buffer.from(input.base64, "base64");
    const valid = image
      ? bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a"
      : bytes.subarray(0, 3).toString("ascii") === "ID3" ||
        (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0);
    if (!valid) throw new MediaError("Uploaded quiz assets must be PNG images or MP3 audio.");
    await writeFile(path, bytes, { flag: "wx", mode: 0o600 });
    return path;
  };
  const abandon = async (output: { id: string; outputDirectory?: string }) => {
    await rm(join(root, output.id), { recursive: true, force: true });
    if (output.outputDirectory) await rmdir(output.outputDirectory);
  };
  const clearInputs = (id: string) =>
    rm(join(root, jobId.parse(id), "inputs"), { recursive: true, force: true });
  const release = async (ref: string) => {
    const [id, name] = fileId.parse(ref).split("/");
    const record = await readJob(id);
    const status = await readJobStatus(id);
    if (
      record?.outputDirectory ||
      status?.status !== "succeeded" ||
      !status.files.some((file) => file.path === name)
    ) {
      throw new MediaError("Only completed scratch files can be released.");
    }
    const path = join(root, id, fileName.parse(name));
    if ((await realpath(dirname(path))) !== dirname(path))
      throw new MediaError("Invalid scratch directory.");
    try {
      await unlink(await resolveFile(ref));
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    }
  };
  const expire = async (maxAgeMs: number, now = Date.now()) => {
    for (const entry of await readdir(root, { withFileTypes: true })) {
      const id = entry.name;
      if (!entry.isDirectory() || !jobId.safeParse(id).success) continue;
      const marker = join(root, id, "job-status.json");
      const info = await lstat(marker).catch(() => undefined);
      if (!info) {
        const folder = join(root, id);
        const metadata = await lstat(folder).catch(() => undefined);
        if (metadata?.isDirectory() && now - metadata.mtimeMs >= maxAgeMs && !(await readJob(id))) {
          await rm(folder, { recursive: true, force: true });
        }
        continue;
      }
      if (!info.isFile() || now - info.mtimeMs < maxAgeMs) continue;
      const status = await readJobStatus(id);
      if (!status || !isTerminalJob(status.status)) continue;
      await clearInputs(id);
      if ((await readJob(id))?.outputDirectory) continue;
      for (const file of await readdir(join(root, id))) {
        if (!fileName.safeParse(file).success) continue;
        await unlink(join(root, id, file)).catch((error) => {
          if (error.code !== "ENOENT") throw error;
        });
      }
    }
  };
  const download: FileDownload = async (req, res) => {
    const ref = req.url?.slice("/files/".length) ?? "";
    const file = await resolveFile(ref)
      .then((path) => open(path, "r"))
      .catch(() => undefined);
    if (!file) {
      res.writeHead(404).end();
      return;
    }
    try {
      const metadata = await file.stat();
      const name = ref.split("/")[1];
      res.writeHead(200, {
        "cache-control": "private, no-store",
        "content-type": mimeTypes[extname(name)],
        "content-length": metadata.size,
        "content-disposition": `attachment; filename="${name}"`,
        "x-content-type-options": "nosniff",
      });
      await pipeline(file.createReadStream(), res);
    } finally {
      await file.close();
    }
  };
  return {
    allocate,
    checkOutput,
    idempotency: createIdempotency(root),
    readJob,
    saveJob,
    readJobStatus,
    saveJobStatus,
    resolveInput,
    clearInputs,
    abandon,
    release,
    expire,
    describeFile,
    download,
  };
};
