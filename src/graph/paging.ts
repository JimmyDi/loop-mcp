import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { GraphRequest, GraphScope } from "./request.ts";
import { collection } from "./schemas.ts";

const maxCursors = 100;
const cursorLifetime = 10 * 60_000;
export const cursorInput = z.uuid().optional();

type PageRequest = {
  scope: GraphScope;
  kind: string;
  path: string;
  params: Record<string, string>;
  cursor?: string;
};
type SavedPage = { kind: string; route: string; expires: number };

const graphRoute = (next: string) => {
  const url = URL.parse(next);
  if (
    url?.origin !== "https://graph.microsoft.com" ||
    url.username ||
    url.password ||
    url.hash ||
    !url.pathname.startsWith("/v1.0/")
  )
    throw new Error("Microsoft Graph supplied an invalid continuation URL.");
  return url.pathname.slice("/v1.0/".length) + url.search;
};

export const createGraphPager = (send: GraphRequest) => {
  const cursors = new Map<string, SavedPage>();
  return async <T extends z.ZodType>(schema: T, request: PageRequest, signal: AbortSignal) => {
    const { scope, kind, path, params, cursor } = request;
    const now = Date.now();
    for (const [key, saved] of cursors) if (now >= saved.expires) cursors.delete(key);
    const continuation = cursor ? cursors.get(cursor) : undefined;
    if (cursor && continuation?.kind !== kind)
      throw new Error("Unknown or expired Graph page cursor.");
    const raw = continuation
      ? await send(scope, continuation.route, signal)
      : await send(scope, path, signal, { params });
    const { value, "@odata.nextLink": next } = collection(schema).parse(raw);
    if (!next) return { items: value, hasMore: false };
    if (cursors.size >= maxCursors) {
      const oldest = cursors.keys().next().value;
      if (oldest) cursors.delete(oldest);
    }
    const nextCursor = randomUUID();
    cursors.set(nextCursor, { kind, route: graphRoute(next), expires: now + cursorLifetime });
    return { items: value, hasMore: true, nextCursor };
  };
};
