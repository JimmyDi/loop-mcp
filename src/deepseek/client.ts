import type { DeepSeekClient } from "./types.ts";

const baseUrl = "https://api.deepseek.com/v1/tools/";
type QueueJob = {
  signal: AbortSignal;
  cancel: () => void;
  start: () => Promise<void>;
};

const createLimiter = ({ interval, concurrent }: { interval: number; concurrent: number }) => {
  const queue: QueueJob[] = [];
  let active = 0;
  let nextStart = 0;
  let timer: NodeJS.Timeout | undefined;
  const drain = () => {
    const [job] = queue;
    if (timer || active >= concurrent || !job) return;
    const delay = nextStart - performance.now();
    if (delay > 0) {
      timer = setTimeout(() => {
        timer = undefined;
        drain();
      }, Math.ceil(delay));
      return;
    }
    queue.shift();
    active++;
    nextStart = performance.now() + interval;
    job.signal.removeEventListener("abort", job.cancel);
    job.start();
    drain();
  };
  return async <T>(signal: AbortSignal, operation: () => Promise<T>) => {
    signal.throwIfAborted();
    if (queue.length >= 32) throw new Error("DeepSeek request queue is full. Try again later.");
    return await new Promise<T>((resolve, reject) => {
      const job = {
        signal,
        cancel: () => {
          queue.splice(queue.indexOf(job), 1);
          reject(signal.reason);
        },
        start: async () => {
          try {
            resolve(await operation());
          } catch (error) {
            reject(error);
          } finally {
            active--;
            drain();
          }
        },
      };
      signal.addEventListener("abort", job.cancel, { once: true });
      queue.push(job);
      drain();
    });
  };
};

const createOperation = (interval: number, concurrent: number, timeout: number) => {
  const limit = createLimiter({ interval, concurrent });
  return <T>(signal: AbortSignal, operation: (deadline: AbortSignal) => Promise<T>) => {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(timeout)]);
    return limit(deadline, () => operation(deadline));
  };
};

const responseHints: Record<number, string> = {
  401: " Check DEEPSEEK_API_KEY.",
  402: " Check account balance.",
  429: " Try again later.",
};

export const createDeepSeek = (apiKey: string, { request = fetch } = {}): DeepSeekClient => {
  const operations = {
    search: createOperation(10, 32, 30_000),
    fetch: createOperation(40, 16, 45_000),
    ocr: createOperation(0, 4, 185_000),
    asr: createOperation(0, 8, 660_000),
    tts: createOperation(0, 4, 1_810_000),
  };
  const run: DeepSeekClient["run"] = (name, signal, operation) =>
    operations[name](signal, operation);
  const json: DeepSeekClient["json"] = (name, body, signal) =>
    run(name, signal, async (deadline) => {
      const multipart = body instanceof FormData;
      let response: Response;
      try {
        response = await request(new URL(name, baseUrl), {
          method: "POST",
          headers: {
            authorization: `Bearer ${apiKey}`,
            ...(multipart ? {} : { "content-type": "application/json" }),
          },
          body: multipart ? body : JSON.stringify(body),
          redirect: "error",
          signal: deadline,
        });
      } catch (error) {
        deadline.throwIfAborted();
        throw new Error(`Could not reach DeepSeek ${name}.`, { cause: error });
      }
      if (!response.ok) {
        await response.body?.cancel();
        const hint = responseHints[response.status] ?? "";
        throw new Error(`DeepSeek ${name} returned HTTP ${response.status}.${hint}`);
      }
      return await response.json();
    });
  return { json, run, apiKey };
};
