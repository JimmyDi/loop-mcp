import { openAsBlob } from "node:fs";
import { basename } from "node:path";
import { z } from "zod";

export const fileInput = (local: boolean, maxBytes: number) =>
  local
    ? z.strictObject({ path: z.string().min(1) })
    : z.strictObject({
        filename: z.string().min(1).max(255),
        base64: z
          .base64()
          .min(4)
          .max(4 * Math.ceil(maxBytes / 3)),
      });

type FileInput = z.output<ReturnType<typeof fileInput>>;

export const multipart = async (input: FileInput, maxBytes: number, purpose?: string) => {
  const blob =
    "path" in input
      ? await openAsBlob(input.path)
      : new Blob([Buffer.from(input.base64, "base64")]);
  if (blob.size === 0 || blob.size > maxBytes)
    throw new Error("File size is outside the API limits.");
  const form = new FormData();
  form.set("file", blob, basename("path" in input ? input.path : input.filename));
  if (purpose) form.set("purpose", purpose);
  return form;
};
