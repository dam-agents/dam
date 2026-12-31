import { createHash } from "node:crypto";
import { redactSensitive } from "api-server-api";
import type { ModelDialect } from "../../model-catalog/index.js";

type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json =>
  v !== null && typeof v === "object" && !Array.isArray(v);

const MEMO_MAX = 2048;
const memo = new Map<string, string>();

/**
 * UNIT_BOUNDARY_DESCRIPTION: hashes text with sha256 and retrieves or computes
 * the redacted string using a bounded LRU cache, so repeated session history
 * does not re-scan unchanged text on every turn.
 */
export function memoRedact(text: string): string {
  if (text === "") return text;
  const digest = createHash("sha256").update(text).digest("hex");
  const cached = memo.get(digest);
  if (cached !== undefined) {
    memo.delete(digest);
    memo.set(digest, cached);
    return cached;
  }
  const redacted = redactSensitive(text);
  if (memo.size >= MEMO_MAX) {
    memo.delete(memo.keys().next().value!);
  }
  memo.set(digest, redacted);
  return redacted;
}

export function clearMemo(): void {
  memo.clear();
}

export function memoSize(): number {
  return memo.size;
}

const CHAT_ROLES = new Set(["user", "tool", "function", "system", "developer"]);

const RESPONSES_ROLES = new Set(["user", "system", "developer"]);

function redactAnthropicSystem(system: unknown): unknown {
  if (typeof system === "string") return memoRedact(system);
  if (Array.isArray(system)) {
    return system.map((block) => {
      if (
        isObject(block) &&
        block.type === "text" &&
        typeof block.text === "string"
      ) {
        return { ...block, text: memoRedact(block.text) };
      }
      return block;
    });
  }
  return system;
}

function redactAnthropicMessages(messages: unknown[]): unknown[] {
  return messages.map((m) => {
    if (!isObject(m) || m.role !== "user") return m;
    if (typeof m.content === "string") {
      return { ...m, content: memoRedact(m.content) };
    }
    if (Array.isArray(m.content)) {
      const content = m.content.map((part) => {
        if (!isObject(part)) return part;
        if (part.type === "text" && typeof part.text === "string") {
          return { ...part, text: memoRedact(part.text) };
        }
        if (part.type === "tool_result") {
          if (typeof part.content === "string") {
            return { ...part, content: memoRedact(part.content) };
          }
          if (Array.isArray(part.content)) {
            const inner = part.content.map((block) => {
              if (
                isObject(block) &&
                block.type === "text" &&
                typeof block.text === "string"
              ) {
                return { ...block, text: memoRedact(block.text) };
              }
              return block;
            });
            return { ...part, content: inner };
          }
        }
        return part;
      });
      return { ...m, content };
    }
    return m;
  });
}

function redactOpenAiChatMessages(messages: unknown[]): unknown[] {
  return messages.map((m) => {
    if (!isObject(m) || typeof m.role !== "string" || !CHAT_ROLES.has(m.role)) {
      return m;
    }
    if (typeof m.content === "string") {
      return { ...m, content: memoRedact(m.content) };
    }
    if (Array.isArray(m.content)) {
      const content = m.content.map((part) => {
        if (
          isObject(part) &&
          part.type === "text" &&
          typeof part.text === "string"
        ) {
          return { ...part, text: memoRedact(part.text) };
        }
        return part;
      });
      return { ...m, content };
    }
    return m;
  });
}

function redactOpenAiResponsesInput(input: unknown[]): unknown[] {
  return input.map((item) => {
    if (!isObject(item)) return item;
    if (item.type === "message") {
      if (typeof item.role !== "string" || !RESPONSES_ROLES.has(item.role)) {
        return item;
      }
      if (typeof item.content === "string") {
        return { ...item, content: memoRedact(item.content) };
      }
      if (Array.isArray(item.content)) {
        const content = item.content.map((part) => {
          if (
            isObject(part) &&
            (part.type === "input_text" || part.type === "text") &&
            typeof part.text === "string"
          ) {
            return { ...part, text: memoRedact(part.text) };
          }
          return part;
        });
        return { ...item, content };
      }
      return item;
    }
    if (typeof item.type === "string" && item.type.endsWith("_call_output")) {
      if (typeof item.output === "string") {
        return { ...item, output: memoRedact(item.output) };
      }
      if (Array.isArray(item.output)) {
        const output = item.output.map((part) => {
          if (
            isObject(part) &&
            (part.type === "input_text" || part.type === "text") &&
            typeof part.text === "string"
          ) {
            return { ...part, text: memoRedact(part.text) };
          }
          return part;
        });
        return { ...item, output };
      }
      return item;
    }
    return item;
  });
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: walks user messages, tool and function messages,
 * tool-call output items, and platform-authored system/developer/instructions
 * text to replace sensitive data with placeholders before a request leaves
 * for the model provider. Assistant messages, thinking blocks, signatures,
 * and image blocks are untouched.
 */
export function redactModelBody(body: Json, dialect: ModelDialect): Json {
  switch (dialect) {
    case "anthropic-messages": {
      const system =
        "system" in body ? redactAnthropicSystem(body.system) : undefined;
      const messages = Array.isArray(body.messages)
        ? redactAnthropicMessages(body.messages)
        : undefined;
      return {
        ...body,
        ...(system !== undefined && { system }),
        ...(messages !== undefined && { messages }),
      };
    }
    case "openai-chat": {
      const messages = Array.isArray(body.messages)
        ? redactOpenAiChatMessages(body.messages)
        : undefined;
      return {
        ...body,
        ...(messages !== undefined && { messages }),
      };
    }
    case "openai-responses": {
      const instructions =
        typeof body.instructions === "string"
          ? memoRedact(body.instructions)
          : undefined;
      const input =
        typeof body.input === "string"
          ? memoRedact(body.input)
          : Array.isArray(body.input)
            ? redactOpenAiResponsesInput(body.input)
            : undefined;
      return {
        ...body,
        ...(instructions !== undefined && { instructions }),
        ...(input !== undefined && { input }),
      };
    }
  }
}
