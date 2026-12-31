import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import {
  isJSONRPCErrorResponse,
  isJSONRPCResultResponse,
  type JSONRPCErrorResponse,
  type JSONRPCMessage,
  type JSONRPCResultResponse,
} from "@modelcontextprotocol/sdk/types.js";
import { isNonNullObject, redactSensitive } from "api-server-api";
import { getLogger } from "./logger.js";

const REDACTION_FAILED_TEXT =
  "This result could not be checked for sensitive data, so it was not returned. Try again, or tell your owner if it keeps happening.";

function redactedEntry(key: string, value: string): string {
  const named = `${key}: `;
  const redacted = redactSensitive(named + value);
  return redacted.startsWith(named) ? redacted.slice(named.length) : redacted;
}

function redactedNumber(value: number, key?: string): number | string {
  const text = String(value);
  const redacted =
    key === undefined ? redactSensitive(text) : redactedEntry(key, text);
  return redacted === text ? value : redacted;
}

function redactLeaves(value: unknown): unknown {
  if (typeof value === "string") return redactSensitive(value);
  if (typeof value === "number") return redactedNumber(value);
  if (Array.isArray(value)) return (value as unknown[]).map(redactLeaves);
  if (!isNonNullObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, leaf]) => [
      key,
      typeof leaf === "string"
        ? redactedEntry(key, leaf)
        : typeof leaf === "number"
          ? redactedNumber(leaf, key)
          : redactLeaves(leaf),
    ]),
  );
}

function structureOf(value: unknown): unknown {
  if (typeof value === "string") return "";
  if (Array.isArray(value)) return (value as unknown[]).map(structureOf);
  if (!isNonNullObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, leaf]) => [key, structureOf(leaf)]),
  );
}

function parsedJson(text: string): unknown {
  if (!/^\s*[{[]/.test(text)) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function redactedText(text: string): string {
  const redacted = redactSensitive(text);
  if (redacted === text) return text;
  const original = parsedJson(text);
  if (original === undefined) return redacted;
  const kept = parsedJson(redacted);
  if (
    kept !== undefined &&
    JSON.stringify(structureOf(kept)) === JSON.stringify(structureOf(original))
  )
    return redacted;
  return JSON.stringify(
    redactLeaves(original),
    null,
    text.includes("\n") ? 2 : 0,
  );
}

function redactedContent(content: unknown): unknown {
  if (!Array.isArray(content)) return content;
  return (content as unknown[]).map((block) =>
    isNonNullObject(block) &&
    block.type === "text" &&
    typeof block.text === "string"
      ? { ...block, text: redactedText(block.text) }
      : block,
  );
}

function redactedResponse(
  message: JSONRPCResultResponse | JSONRPCErrorResponse,
): JSONRPCMessage {
  if ("error" in message)
    return {
      ...message,
      error: {
        ...message.error,
        message: redactSensitive(message.error.message),
      },
    };
  const { content, structuredContent } = message.result;
  if (content === undefined && structuredContent === undefined) return message;
  return {
    ...message,
    result: {
      ...message.result,
      ...(content !== undefined && { content: redactedContent(content) }),
      ...(structuredContent !== undefined && {
        structuredContent: redactLeaves(structuredContent),
      }),
    },
  };
}

function refusalTo(
  message: JSONRPCResultResponse | JSONRPCErrorResponse,
): JSONRPCMessage {
  if ("error" in message)
    return {
      jsonrpc: "2.0",
      id: message.id,
      error: { code: message.error.code, message: REDACTION_FAILED_TEXT },
    };
  return {
    jsonrpc: "2.0",
    id: message.id,
    result: {
      content: [{ type: "text", text: REDACTION_FAILED_TEXT }],
      isError: true,
    },
  };
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: replaces the personal data and secrets in what a platform MCP tool returns with placeholders before the response leaves the harness API server. It wraps `transport.send`, so every tool result takes this path, in JSON and in event-stream mode alike. It redacts the text blocks of a result, the strings under its `structuredContent` and the message of an error response, and leaves an image, any other block, a notification and every other response as they are. A text that is a JSON document stays a JSON document with the same structure: when the plain text redaction would break it, only its string and number values are redacted, and a number that is personal data becomes a placeholder string. An email address stays, as in a prompt. When the scan fails, the original is not sent: the caller gets an error result, or for an error response an error, with a generic text and the same request id, and the log names the request id only. It wraps the sender `connect` installs, so call it after `connect`.
 */
export function redactToolResults(transport: Transport): void {
  const deliver = transport.send.bind(transport);
  transport.send = (message, options) => {
    if (!isJSONRPCResultResponse(message) && !isJSONRPCErrorResponse(message))
      return deliver(message, options);
    let outgoing: JSONRPCMessage;
    try {
      outgoing = redactedResponse(message);
    } catch {
      getLogger().error({ id: message.id }, "mcp.result_redaction_failed");
      outgoing = refusalTo(message);
    }
    return deliver(outgoing, options);
  };
}
