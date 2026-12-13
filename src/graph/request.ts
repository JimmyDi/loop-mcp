export type GraphScope =
  | "Mail.ReadBasic"
  | "Mail.Read"
  | "Mail.ReadWrite"
  | "Calendars.ReadWrite"
  | "Files.ReadWrite";

export type AuthorizeGraph = (
  scope: GraphScope,
  signal: AbortSignal,
  refresh?: boolean,
) => Promise<string>;

type RequestOptions = {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  params?: Record<string, string>;
  headers?: Record<string, string>;
  body?: string;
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

export const createGraphRequest =
  (authorize: AuthorizeGraph, request: typeof fetch): GraphRequest =>
  async (scope, path, signal, { method = "GET", params, headers, body } = {}) => {
    const url = new URL(`https://graph.microsoft.com/v1.0/${path}`);
    url.search = new URLSearchParams(params).toString();
    const query = async (refresh: boolean) => {
      const token = await authorize(scope, signal, refresh);
      signal.throwIfAborted();
      return request(url, {
        method,
        signal,
        redirect: "error",
        body,
        headers: { ...headers, Authorization: `Bearer ${token}` },
      });
    };

    let response = await query(false);
    if (method === "GET" && response.status === 401) {
      await response.body?.cancel();
      response = await query(true);
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new GraphRequestError(response.status);
    }
    if (response.status === 204) return undefined;
    return response.json();
  };

export class GraphRequestError extends Error {
  readonly status: number;

  constructor(status: number) {
    super("Microsoft Graph rejected the request.");
    this.status = status;
  }
}
