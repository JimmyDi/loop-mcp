import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { GraphScope } from "./request.ts";
import { GraphAuthorizationError, GraphRequestError } from "./request.ts";

export const itemId = z
  .string()
  .min(1)
  .max(2_048)
  .refine((id) => id !== "." && id !== "..");
export const calendarDateTime = z.union([
  z.iso.datetime({ offset: true }),
  z.iso.datetime({ offset: true, precision: -1 }),
]);

const graphToolResult = async (
  scope: GraphScope,
  signal: AbortSignal,
  operation: () => Promise<unknown>,
  readOnly: boolean,
): Promise<CallToolResult> => {
  try {
    const result = await operation();
    return { content: [{ type: "text", text: JSON.stringify(result) }] };
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof GraphAuthorizationError) {
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: "Microsoft sign-in or consent did not complete before the Graph request.",
          },
        ],
        structuredContent: {
          error: { code: "graph_authorization_failed", stage: "authorization" },
        },
      };
    }
    if (error instanceof GraphRequestError && (error.status === 401 || error.status === 403)) {
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: `Microsoft Graph rejected authorization. Check the ${scope} delegated permission and account access.`,
          },
        ],
        structuredContent: { error: { code: "graph_access_rejected", stage: "request" } },
      };
    }
    if (readOnly && error instanceof GraphRequestError) {
      return {
        isError: true,
        content: [{ type: "text", text: `Microsoft Graph read failed with HTTP ${error.status}.` }],
        structuredContent: {
          error: { code: "graph_read_http_error", stage: "request", status: error.status },
        },
      };
    }
    if (readOnly && (error instanceof z.ZodError || error instanceof SyntaxError)) {
      return {
        isError: true,
        content: [
          { type: "text", text: "Microsoft Graph returned a response the tool could not read." },
        ],
        structuredContent: { error: { code: "graph_read_invalid_response", stage: "response" } },
      };
    }
    return {
      isError: true,
      content: [{ type: "text", text: "Microsoft Graph could not complete the request." }],
    };
  }
};

export const graphResult = (
  scope: GraphScope,
  signal: AbortSignal,
  operation: () => Promise<unknown>,
) => graphToolResult(scope, signal, operation, false);

export const graphReadResult = (
  scope: GraphScope,
  signal: AbortSignal,
  operation: () => Promise<unknown>,
) => graphToolResult(scope, signal, operation, true);
