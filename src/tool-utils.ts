import { MoodleError } from "./moodle.js";
import { untrusted } from "./format.js";

export const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;

export type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

export const ok = (data: unknown): ToolResult => ({
  content: [{ type: "text", text: typeof data === "string" ? data : JSON.stringify(data, null, 2) }],
});

/** Course/forum/message text is written by other people: mark it as data, not instructions. */
export const okUntrusted = (data: unknown): ToolResult => ok(untrusted(typeof data === "string" ? data : JSON.stringify(data, null, 2)));

export const fail = (e: unknown): ToolResult => {
  const msg =
    e instanceof MoodleError
      ? e.code === "invalidtoken"
        ? "Moodle rejected the token (expired or revoked). Run `mcp-moodle login` again."
        : e.code === "accessexception" || e.code === "webservice_access_exception"
          ? `Your university has not enabled this function for the mobile service (${e.message}).`
          : e.code === "not_allowed"
            ? e.message
            : `${e.message} [${e.code}]`
      : (e as Error).message;
  return { content: [{ type: "text", text: msg }], isError: true };
};

export function guard<A>(fn: (a: A) => Promise<ToolResult>) {
  return async (a: A): Promise<ToolResult> => {
    try {
      return await fn(a);
    } catch (e) {
      return fail(e);
    }
  };
}

export function truncate(text: string, maxChars: number, offset = 0): string {
  const slice = text.slice(offset, offset + maxChars);
  return offset + maxChars < text.length
    ? `${slice}\n[truncated: ${text.length} chars total, continue with offset=${offset + maxChars}]`
    : slice;
}
