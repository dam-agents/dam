import {
  isNonNullObject,
  isResponse,
  redactSensitive,
  STEER_METHOD,
  type JsonRpcFrame,
} from "api-server-api";

type Walk = (value: unknown) => unknown;

const text: Walk = (value) =>
  typeof value === "string" ? redactSensitive(value) : value;

const inFields =
  (fields: Record<string, Walk>): Walk =>
  (value) => {
    if (!isNonNullObject(value) || Array.isArray(value)) return value;
    let changed: Record<string, unknown> | null = null;
    for (const [key, walk] of Object.entries(fields)) {
      const before = value[key];
      const after = walk(before);
      if (after === before) continue;
      changed ??= { ...value };
      changed[key] = after;
    }
    return changed ?? value;
  };

const eachItem =
  (walk: Walk): Walk =>
  (value) => {
    if (!Array.isArray(value)) return value;
    const items = value as unknown[];
    const walked = items.map(walk);
    return walked.some((item, index) => item !== items[index]) ? walked : value;
  };

const promptBlock = inFields({ text, resource: inFields({ text }) });
const promptBlocks = eachItem(promptBlock);

const PROMPT_PARAMS = inFields({ prompt: promptBlocks });

const PARAMS_REDACTIONS = new Map<string, Walk>([
  ["session/prompt", PROMPT_PARAMS],
  [STEER_METHOD, PROMPT_PARAMS],
  ["platform/updateQueued", PROMPT_PARAMS],
  ["platform/rewriteFrom", inFields({ prompt: promptBlocks, title: text })],
  [
    "platform/recordUndelivered",
    inFields({
      prompts: eachItem(inFields({ blocks: promptBlocks, reason: text })),
    }),
  ],
  [
    "session/new",
    inFields({ _meta: inFields({ platform: inFields({ title: text }) }) }),
  ],
]);

const KEPT_RESULT_PATHS = new Set([
  "_meta.platform.answeredBy",
  "outcome.optionId",
]);

function redactLeaves(value: unknown, path: string): unknown {
  if (typeof value === "string") return redactSensitive(value);
  if (Array.isArray(value)) {
    const items = value as unknown[];
    const walked = items.map((item) => redactLeaves(item, path));
    return walked.some((item, index) => item !== items[index]) ? walked : value;
  }
  if (!isNonNullObject(value)) return value;
  let changed: Record<string, unknown> | null = null;
  for (const [key, before] of Object.entries(value)) {
    const childPath = path === "" ? key : `${path}.${key}`;
    if (KEPT_RESULT_PATHS.has(childPath)) continue;
    const after = redactLeaves(before, childPath);
    if (after === before) continue;
    changed ??= { ...value };
    changed[key] = after;
  }
  return changed ?? value;
}

const RESPONSE_REDACTION = inFields({
  result: (result) => redactLeaves(result, ""),
});

/**
 * UNIT_BOUNDARY_DESCRIPTION: the client frame with the personal data and secrets in its text replaced by placeholders, before the runtime stores, queues, titles or forwards it. It covers the text of a prompt, a steer, a queue edit, a rewrite and an undelivered prompt, the title a rewrite or a new Session names, and every string in a client's answer to an agent request except who answered and which option was picked. It returns the same frame object when nothing changed, so a caller can keep the original line. A frame of any other method is returned as it is. It throws when the scan fails, and the caller must then not pass the frame on.
 */
export function redactClientFrame(frame: JsonRpcFrame): JsonRpcFrame {
  if (isResponse(frame)) return RESPONSE_REDACTION(frame) as JsonRpcFrame;
  const method = (frame as { method?: unknown }).method;
  const redaction =
    typeof method === "string" ? PARAMS_REDACTIONS.get(method) : undefined;
  return redaction === undefined
    ? frame
    : (inFields({ params: redaction })(frame) as JsonRpcFrame);
}
