export const graphScopes = [
  "Mail.ReadWrite",
  "Mail.Send",
  "Calendars.ReadWrite",
  "Files.ReadWrite",
  "Files.ReadWrite.All",
  "Tasks.ReadWrite",
  "Contacts.ReadWrite",
  "Notes.ReadWrite",
] as const;
export type GraphScope = (typeof graphScopes)[number];

export type AuthorizeGraph = (
  scope: GraphScope,
  signal: AbortSignal,
  refresh?: boolean,
) => Promise<string>;

export const jsonHeaders = { "Content-Type": "application/json" };

type RequestOptions = {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  params?: Record<string, string>;
  headers?: Record<string, string>;
  body?: string;
  expectedStatus?: 202;
  responseType?: "text" | "redirect";
};

export type GraphRequest = (
  scope: GraphScope,
  path: string,
  signal: AbortSignal,
  options?: RequestOptions,
) => Promise<unknown>;

export const encodeId = (id: string) => {
  if (!id || id === "." || id === "..") throw new Error("Invalid Microsoft Graph item ID.");
  return encodeURIComponent(id);
};

export class GraphAuthorizationError extends Error {
  constructor() {
    super("Microsoft sign-in or consent did not complete.");
  }
}

const authorizeRequest = async (
  authorize: AuthorizeGraph,
  scope: GraphScope,
  signal: AbortSignal,
  refresh: boolean,
) => {
  try {
    return await authorize(scope, signal, refresh);
  } catch {
    signal.throwIfAborted();
    if (refresh) throw new GraphRequestError(401);
    throw new GraphAuthorizationError();
  }
};

export const createGraphRequest =
  (authorize: AuthorizeGraph, request: typeof fetch): GraphRequest =>
  async (
    scope,
    path,
    signal,
    { method = "GET", params, headers, body, expectedStatus, responseType } = {},
  ) => {
    const url = new URL(`https://graph.microsoft.com/v1.0/${path}`);
    if (params) url.search = new URLSearchParams(params).toString();
    const query = async (refresh: boolean) => {
      const token = await authorizeRequest(authorize, scope, signal, refresh);
      signal.throwIfAborted();
      return request(url, {
        method,
        signal,
        redirect: responseType === "redirect" ? "manual" : "error",
        body,
        headers: { ...headers, Authorization: `Bearer ${token}` },
      });
    };

    let response = await query(false);
    if (method === "GET" && response.status === 401) {
      await response.body?.cancel();
      response = await query(true);
    }
    if (responseType === "redirect" && response.status === 302) {
      const location = response.headers.get("Location");
      await response.body?.cancel();
      if (location) return location;
    }
    if (!response.ok || (expectedStatus !== undefined && response.status !== expectedStatus)) {
      await response.body?.cancel();
      throw new GraphRequestError(response.status);
    }
    if (response.status === 204 || response.status === expectedStatus) return undefined;
    return responseType === "text" ? response.text() : response.json();
  };

export class GraphRequestError extends Error {
  readonly status: number;

  constructor(status: number) {
    super("Microsoft Graph rejected the request.");
    this.status = status;
  }
}
