import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";

const finishPage = (success: boolean) =>
  success
    ? "Microsoft sign-in received. Return to your MCP client to continue."
    : "Microsoft sign-in did not complete. Return to your MCP client to try again.";

export const createSignInCallback = async (signal: AbortSignal) => {
  signal.throwIfAborted();
  const state = randomBytes(32).toString("hex");
  const expectedState = Buffer.from(state);
  const code = Promise.withResolvers<string>();
  // Cancellation can arrive while the authorization URL is being prepared.
  void code.promise.catch(() => {});
  let redirectUri: string;
  const server = createServer({ requestTimeout: 5_000, keepAliveTimeout: 1_000 }, (req, res) => {
    const url = URL.parse(req.url ?? "", redirectUri);
    const receivedState = Buffer.from(url?.searchParams.get("state") ?? "");
    const valid =
      req.method === "GET" &&
      url?.origin === new URL(redirectUri).origin &&
      req.headers.host === url.host &&
      url.pathname === "/" &&
      receivedState.length === expectedState.length &&
      timingSafeEqual(receivedState, expectedState);
    if (!valid) {
      res.writeHead(400).end();
      return;
    }
    const value = url.searchParams.get("code");
    const success = Boolean(value) && !url.searchParams.has("error");
    res
      .writeHead(success ? 200 : 400, {
        "Cache-Control": "no-store",
        "Content-Type": "text/plain; charset=utf-8",
        "Referrer-Policy": "no-referrer",
      })
      .end(finishPage(success));
    if (success && value) code.resolve(value);
    else code.reject(new Error("Microsoft sign-in did not complete."));
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("Microsoft sign-in callback could not start.");
  }
  redirectUri = `http://localhost:${address.port}`;
  const onAbort = () => code.reject(signal.reason);
  const onError = () => code.reject(new Error("Microsoft sign-in callback failed."));
  signal.addEventListener("abort", onAbort, { once: true });
  server.on("error", onError);
  if (signal.aborted) onAbort();
  return {
    redirectUri,
    state,
    code: code.promise,
    close: () => {
      signal.removeEventListener("abort", onAbort);
      server.close();
    },
  };
};
