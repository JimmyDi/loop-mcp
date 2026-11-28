const baseUrl = "https://api.deepseek.com/v1/tools/";
const limits = {
  search: { interval: 10, concurrent: 32, timeout: 30_000 },
  fetch: { interval: 40, concurrent: 16, timeout: 45_000 },
  ocr: { interval: 0, concurrent: 4, timeout: 185_000 },
  asr: { interval: 0, concurrent: 8, timeout: 660_000 },
  tts: { interval: 0, concurrent: 4, timeout: 1_810_000 },
};

const createLimiter = ({ interval, concurrent }) => {
  const queue = [];
  let active = 0;
  let nextStart = 0;
  let timer;
  const drain = () => {
    if (timer || active >= concurrent || queue.length === 0) return;
    const delay = nextStart - performance.now();
    if (delay > 0) {
      timer = setTimeout(() => {
        timer = undefined;
        drain();
      }, Math.ceil(delay));
      return;
    }
    const job = queue.shift();
    active++;
    nextStart = performance.now() + interval;
    job.signal.removeEventListener("abort", job.cancel);
    job.start();
    drain();
  };
  return async (signal, operation) => {
    signal.throwIfAborted();
    if (queue.length >= 32) throw new Error("DeepSeek request queue is full. Try again later.");
    return await new Promise((resolve, reject) => {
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

export const createDeepSeek = (apiKey, { request = fetch } = {}) => {
  const gates = Object.fromEntries(
    Object.entries(limits).map(([name, limit]) => [name, createLimiter(limit)]),
  );
  const run = (name, signal, operation) => {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(limits[name].timeout)]);
    return gates[name](deadline, () => operation(deadline));
  };
  const json = (name, body, signal) =>
    run(name, signal, async (deadline) => {
      const multipart = body instanceof FormData;
      let response;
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
        const hint =
          {
            401: " Check DEEPSEEK_API_KEY.",
            402: " Check account balance.",
            429: " Try again later.",
          }[response.status] ?? "";
        throw new Error(`DeepSeek ${name} returned HTTP ${response.status}.${hint}`);
      }
      return await response.json();
    });
  return { json, run, apiKey };
};
