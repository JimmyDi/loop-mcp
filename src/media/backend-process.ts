import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { createMediaClient } from "./client.ts";
import { MediaError } from "./types.ts";

export const startBackendProcess = async (directory: string) => {
  const backend =
    process.env.LOOP_MCP_MEDIA_BACKEND_DIR?.trim() ||
    fileURLToPath(new URL("../../src/media-backend/", import.meta.url));
  if (!isAbsolute(backend) || !existsSync(join(backend, "media_backend", "__main__.py"))) {
    throw new MediaError(
      "Set LOOP_MCP_MEDIA_BACKEND_DIR to an installed Python media backend directory.",
    );
  }
  const windows = process.platform === "win32";
  const venv = join(
    backend,
    ".venv",
    windows ? "Scripts" : "bin",
    windows ? "python.exe" : "python",
  );
  const executable =
    process.env.LOOP_MCP_MEDIA_PYTHON?.trim() ||
    (existsSync(venv) ? venv : windows ? "python" : "python3");
  const token = randomBytes(32).toString("hex");
  const child = spawn(executable, ["-m", "media_backend"], {
    cwd: backend,
    env: {
      ...process.env,
      LOOP_MCP_MEDIA_DIRECTORY: directory,
      PYTHONDONTWRITEBYTECODE: "1",
      LOOP_MCP_MANAGED_BACKEND: "1",
      LOCAL_SERVICE_TOKEN: token,
    },
    stdio: ["pipe", "pipe", "inherit"],
    windowsHide: true,
  });
  child.unref();
  if ("unref" in child.stdin && typeof child.stdin.unref === "function") child.stdin.unref();
  child.stdin.on("error", () => undefined);
  let exited = false;
  const closed = new Promise<void>((resolve) =>
    child.once("close", () => {
      exited = true;
      resolve();
    }),
  );
  const stop = async () => {
    child.stdin.end();
    const timer = setTimeout(() => child.kill("SIGKILL"), 8_000);
    try {
      await closed;
    } finally {
      clearTimeout(timer);
    }
  };
  const lines = createInterface({ input: child.stdout });
  try {
    const origin = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new MediaError("Timed out starting the Python media backend.")),
        20_000,
      );
      lines.once("line", (line) => {
        clearTimeout(timer);
        resolve(line);
      });
      child.once("error", () => {
        clearTimeout(timer);
        reject(new MediaError("Could not start Python. Check the media backend installation."));
      });
      void closed.then(() => {
        clearTimeout(timer);
        reject(new MediaError("The Python media backend exited during startup."));
      });
    });
    if (!/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(origin)) {
      throw new MediaError("The Python media backend did not report a valid listening address.");
    }
    return {
      client: createMediaClient(origin, token),
      alive: () => !exited && child.exitCode === null && child.signalCode === null,
      stop,
    };
  } catch (error) {
    await stop();
    throw error;
  } finally {
    lines.close();
    child.stdout.destroy();
  }
};
