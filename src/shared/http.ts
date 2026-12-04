import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";

import type { ServerFactory } from "./types.ts";

const digest = (value: string) => createHash("sha256").update(value).digest();
const bodyLimit = 12 * 1024 ** 2;

const checkRequest = (req: IncomingMessage, token: Buffer) => {
  if (req.url !== "/mcp") return 404;
  if (req.headers.origin !== undefined) return 403;
  if (!timingSafeEqual(digest(req.headers.authorization ?? ""), token)) return 401;
  if (req.method !== "POST") return 405;
  if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json")
    return 415;
  if (Number(req.headers["content-length"]) > bodyLimit) return 413;
};

const readBody = async (req: IncomingMessage): Promise<unknown> => {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > bodyLimit) return undefined;
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString());
};

const reject = (res: ServerResponse, status: number) => {
  if (status === 401) res.setHeader("www-authenticate", "Bearer");
  if (status === 405) res.setHeader("allow", "POST");
  res.writeHead(status, { connection: "close" }).end();
};

export const createHttp = (makeServer: ServerFactory, bearer: string) => {
  const token = digest(`Bearer ${bearer}`);
  let inFlight = 0;
  return createServer({ requestTimeout: 45_000, headersTimeout: 15_000 }, async (req, res) => {
    const status = checkRequest(req, token);
    if (status) return reject(res, status);
    if (inFlight >= 16) return reject(res, 503);
    inFlight++;
    try {
      let body: unknown;
      try {
        body = await readBody(req);
      } catch {
        return reject(res, 400);
      }
      if (body === undefined) return reject(res, 413);
      if (body === null || typeof body !== "object" || Array.isArray(body)) return reject(res, 400);
      const server = makeServer();
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      await server.connect(transport);
      const close = () => {
        void server.close().catch(() => undefined);
      };
      res.once("close", close);
      if (res.destroyed) close();
      else await transport.handleRequest(req, res, body);
    } catch {
      if (!res.headersSent) reject(res, 500);
      else res.destroy();
    } finally {
      inFlight--;
    }
  });
};
