import { z } from "zod";

const responseSchema = z.object({
  value: z.array(
    z.object({
      subject: z.string().nullable(),
      receivedDateTime: z.string(),
    }),
  ),
});

export type MailSummary = z.infer<typeof responseSchema>["value"][number];
export type AuthorizeMail = (signal: AbortSignal, refresh?: boolean) => Promise<string>;
export type ListRecentMail = (limit: number, signal: AbortSignal) => Promise<MailSummary[]>;

export const createListRecentMail =
  (authorize: AuthorizeMail, request: typeof fetch = fetch): ListRecentMail =>
  async (limit, signal) => {
    const url = new URL("https://graph.microsoft.com/v1.0/me/messages");
    url.searchParams.set("$top", String(limit));
    url.searchParams.set("$select", "subject,receivedDateTime");
    url.searchParams.set("$orderby", "receivedDateTime desc");

    const query = async (refresh: boolean) => {
      const token = await authorize(signal, refresh);
      signal.throwIfAborted();
      return request(url, {
        signal,
        redirect: "error",
        headers: { Authorization: `Bearer ${token}` },
      });
    };

    let response = await query(false);
    if (response.status === 401) {
      await response.body?.cancel();
      response = await query(true);
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new GraphRequestError(response.status);
    }
    return responseSchema.parse(await response.json()).value.slice(0, limit);
  };

export class GraphRequestError extends Error {
  readonly status: number;

  constructor(status: number) {
    super("Microsoft Graph rejected the request.");
    this.status = status;
  }
}
