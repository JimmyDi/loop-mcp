import { randomUUID } from "node:crypto";
import { link, lstat, mkdir, open, readFile, realpath, unlink, writeFile } from "node:fs/promises";
import { dirname, extname, isAbsolute, join } from "node:path";
import { pipeline } from "node:stream/promises";
import type { FileDownload } from "../shared/types.ts";
import type { JobRecord, JobStatus } from "./types.ts";
import { fileId, isTerminalJob, jobId, jobRecord, jobStatus } from "./types.ts";

const mimeTypes: Record<string, string> = {
  ".png": "image/png",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
  ".pdf": "application/pdf",
};

export const createMediaFiles = async (directory: string) => {
  if (!isAbsolute(directory)) throw new Error("LOOP_MCP_MEDIA_DIRECTORY must be an absolute path.");
  // The backend requires image and video outputs to be under .sedona/artifacts.
  const storage = join(directory, ".sedona", "artifacts", "media-mcp");
  await mkdir(storage, { recursive: true, mode: 0o700 });
  const root = await realpath(storage);
  const allocate = async () => {
    const id = randomUUID();
    const path = join(root, id);
    await mkdir(path, { mode: 0o700 });
    return { id, path };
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
  const saveJobStatus = async (id: string, status: JobStatus) => {
    if (!isTerminalJob(status.status)) return;
    const folder = join(root, jobId.parse(id));
    const temporary = join(folder, `${randomUUID()}.tmp`);
    try {
      await writeFile(temporary, JSON.stringify(status), { flag: "wx", mode: 0o600 });
      await link(temporary, join(folder, "job-status.json"));
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
    } finally {
      await unlink(temporary).catch((error) => {
        if (error.code !== "ENOENT") throw error;
      });
    }
  };
  const saveJob = (id: string, record: JobRecord) =>
    writeFile(join(root, jobId.parse(id), "job.json"), JSON.stringify(record), {
      flag: "wx",
      mode: 0o600,
    });
  const resolveFile = async (id: string) => {
    const [job, name] = fileId.parse(id).split("/");
    const folder = join(root, job);
    const path = join(folder, name);
    const actual = await realpath(path);
    if (actual !== path || dirname(actual) !== folder || !(await lstat(actual)).isFile()) {
      throw new Error("Invalid media file path.");
    }
    return actual;
  };
  const describeFile = async (id: string, name: string, local: boolean) => {
    const ref = [id, name].join("/");
    const path = await resolveFile(ref);
    return {
      fileId: ref,
      name,
      mimeType: mimeTypes[extname(name)],
      sizeBytes: (await lstat(path)).size,
      ...(local ? { path } : { downloadPath: "/files/".concat(ref) }),
    };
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
    readJob,
    saveJob,
    readJobStatus,
    saveJobStatus,
    resolveFile,
    describeFile,
    download,
  };
};
