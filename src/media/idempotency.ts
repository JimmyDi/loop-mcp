import { createHash, randomUUID } from "node:crypto";
import { link, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { type JobKind, jobId, MediaError } from "./types.ts";

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const claimSchema = z.object({ id: jobId, fingerprint: z.string() });

export const createIdempotency = (root: string) => (kind: JobKind, key: string, input: object) => {
  const directory = join(root, "submissions");
  const path = join(directory, digest(JSON.stringify([kind, key])));
  const fingerprint = digest(JSON.stringify(input));
  return {
    read: async () => {
      let contents: string;
      try {
        contents = await readFile(path, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw error;
      }
      const claim = claimSchema.parse(JSON.parse(contents));
      if (claim.fingerprint !== fingerprint) {
        throw new MediaError(
          "This idempotency key already refers to different inputs.",
          "idempotency_conflict",
          "submit",
        );
      }
      return claim.id;
    },
    reserve: async (id: string) => {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const temporary = join(directory, randomUUID());
      try {
        await writeFile(temporary, JSON.stringify({ id, fingerprint }), {
          flag: "wx",
          mode: 0o600,
        });
        await link(temporary, path);
        return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
        throw error;
      } finally {
        await unlink(temporary).catch((error) => {
          if (error.code !== "ENOENT") throw error;
        });
      }
    },
    release: () => unlink(path),
  };
};
