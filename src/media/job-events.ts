import type { JobStatus } from "./types.ts";
import { isTerminalJob, jobStatus, MediaError } from "./types.ts";

const maxFrameSize = 1024 * 1024;

export const readJobEvents = async (
  response: Response,
  id: string,
  update: (job: JobStatus) => void,
) => {
  if (!response.ok || !response.headers.get("content-type")?.startsWith("text/event-stream")) {
    await response.body?.cancel();
    throw new MediaError("The backend did not provide a job event stream.", "events_unavailable");
  }
  if (!response.body) throw new MediaError("The backend job event stream was empty.");
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      for (
        let boundary = /\r?\n\r?\n/.exec(buffer);
        boundary;
        boundary = /\r?\n\r?\n/.exec(buffer)
      ) {
        if (boundary.index > maxFrameSize) throw new MediaError("Media job event is too large.");
        const frame = buffer.slice(0, boundary.index);
        buffer = buffer.slice(boundary.index + boundary[0].length);
        const lines = frame.split(/\r?\n/);
        if (!lines.some((line) => /^event: ?status$/.test(line))) continue;
        const data = lines
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).replace(/^ /, ""))
          .join("\n");
        const job = jobStatus.parse(JSON.parse(data));
        if (job.job_id !== id) throw new MediaError("Media backend returned a different job ID.");
        update(job);
        if (isTerminalJob(job.status)) return;
      }
      if (buffer.length > maxFrameSize) throw new MediaError("Media job event is too large.");
    }
    throw new MediaError("The backend job event stream closed before completion.");
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
};
