import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { GraphScope } from "./request.ts";
import { GraphRequestError } from "./request.ts";

export const itemId = z
  .string()
  .min(1)
  .max(2_048)
  .refine((id) => id !== "." && id !== "..");
export const graphResult = async (
  scope: GraphScope,
  signal: AbortSignal,
  operation: () => Promise<unknown>,
): Promise<CallToolResult> => {
  try {
    const result = await operation();
    return { content: [{ type: "text", text: JSON.stringify(result) }] };
  } catch (error) {
    signal.throwIfAborted();
    const message =
      error instanceof GraphRequestError && error.status === 403
        ? `Microsoft Graph denied access. Check the ${scope} delegated permission and account access.`
        : "Microsoft Graph could not complete the request. Complete browser sign-in if prompted.";
    return { isError: true, content: [{ type: "text", text: message }] };
  }
};
