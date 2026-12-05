import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { MediaError } from "./types.ts";

export const inside = (root: string, path: string) => {
  const difference = relative(root, path);
  return difference.split(sep)[0] !== ".." && !isAbsolute(difference);
};

export const checkedPath = async (root: string | undefined, path: string, directory: boolean) => {
  if (!root || !isAbsolute(path) || path.includes("\0") || !inside(root, path)) {
    throw new MediaError("Path must be inside LOOP_MCP_MEDIA_ARTIFACT_ROOT.");
  }
  const actual = await realpath(path).catch(() => undefined);
  if (!actual || actual !== resolve(path) || !inside(root, actual)) {
    throw new MediaError("Shared media path must exist without symbolic links.");
  }
  const info = await lstat(actual);
  if (directory ? !info.isDirectory() : !info.isFile()) {
    throw new MediaError("Shared media path has an unexpected file type.");
  }
  return actual;
};
