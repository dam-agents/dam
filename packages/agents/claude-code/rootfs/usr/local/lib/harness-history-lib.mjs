import { createReadStream } from "node:fs";
import { open, readdir, stat } from "node:fs/promises";
import { createInterface } from "node:readline";
import { homedir } from "node:os";
import { join } from "node:path";

const adapter = "/usr/local/lib/harness/claude-code/adapter";
const modulesPromise = Promise.all([
  import(`${adapter}/sdk-to-acp.js`),
  import(`${adapter}/message-filters.js`),
  import(`${adapter}/claude-agent-sdk.js`),
]).then(([toAcp, filters, sdk]) => ({ agent: { ...toAcp, ...filters }, sdk }));
modulesPromise.catch(() => {});

function parentToolUseIdOf(message) {
  const id = message.parent_tool_use_id;
  return typeof id === "string" ? id : null;
}

function stripSubagentTextAndThinking(content) {
  if (!Array.isArray(content)) return content;
  return content.filter(
    (item) =>
      !item ||
      typeof item !== "object" ||
      !("type" in item) ||
      (item.type !== "text" && item.type !== "thinking"),
  );
}

function isNoResponseFiller(message) {
  const content = message.content;
  return (
    message.model === "<synthetic>" &&
    Array.isArray(content) &&
    content.length === 1 &&
    content[0]?.type === "text" &&
    content[0].text === "No response requested."
  );
}

function stampOf(message) {
  const timestamp = message.timestamp;
  return typeof timestamp === "string" && Number.isFinite(Date.parse(timestamp))
    ? timestamp
    : null;
}

function isUserText(notification) {
  const update = notification?.update;
  return (
    update?.sessionUpdate === "user_message_chunk" &&
    update.content?.type === "text"
  );
}

function objectOr(value) {
  return typeof value === "object" && value !== null ? value : {};
}

function promptIdOf(message) {
  const id = message.promptId;
  return typeof id === "string" && id !== "" ? id : null;
}

function isToolResultOnly(content) {
  return (
    Array.isArray(content) &&
    content.length > 0 &&
    content.every((item) => item?.type === "tool_result")
  );
}

function modelOf(message, parentToolUseId) {
  if (message.type !== "assistant" || parentToolUseId) return null;
  const model = message.message.model;
  return typeof model === "string" && model !== "" && model !== "<synthetic>"
    ? model
    : null;
}

function withStamp(notification, entry, block, at, telemetryPromptId, model) {
  const meta = objectOr(notification._meta);
  return {
    ...notification,
    _meta: {
      ...meta,
      platform: {
        ...objectOr(meta.platform),
        ...(entry ? { entry } : {}),
        ...(block > 0 ? { block } : {}),
        ...(at !== null ? { at } : {}),
        ...(telemetryPromptId !== null ? { telemetryPromptId } : {}),
        ...(model !== null ? { model } : {}),
      },
    },
  };
}

const noop = () => {};
const noopLogger = {
  log: noop,
  error: noop,
  warn: noop,
  info: noop,
  debug: noop,
};
const noopClient = { sessionUpdate: async () => {} };

function framesOf(agent, sessionId, messages) {
  const toolUseCache = {};
  const taskState = new Map();
  const lines = [];
  let telemetryPromptId = null;

  for (const message of messages) {
    const messageId = agent.messageIdForGrouping(message);
    if (
      message.type === "assistant" &&
      (agent.isSyntheticLoginMessage(message.message) ||
        isNoResponseFiller(message.message))
    ) {
      continue;
    }
    const at = stampOf(message);
    let content = message.message.content;
    const parentToolUseId = parentToolUseIdOf(message);
    if (isPrompt(message)) {
      telemetryPromptId = promptIdOf(message);
    }
    if (message.type === "assistant" && parentToolUseId) {
      content = stripSubagentTextAndThinking(content);
    }
    if (message.message.role === "user") {
      content = agent.stripLocalCommandMetadata(content);
      if (content === null) continue;
    }
    let userTextBlock = 0;
    for (const notification of agent.toAcpNotifications(
      content,
      message.message.role,
      sessionId,
      toolUseCache,
      noopClient,
      noopLogger,
      {
        registerHooks: false,
        cwd: process.cwd(),
        taskState,
        messageId,
        parentToolUseId,
      },
    )) {
      lines.push(
        JSON.stringify({
          jsonrpc: "2.0",
          method: "session/update",
          params: withStamp(
            notification,
            messageId,
            isUserText(notification) ? userTextBlock++ : 0,
            at,
            telemetryPromptId,
            modelOf(message, parentToolUseId),
          ),
        }),
      );
    }
  }
  return lines;
}

function isPrompt(message) {
  return (
    message.type === "user" &&
    parentToolUseIdOf(message) === null &&
    !isToolResultOnly(message.message.content)
  );
}

const SESSION_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REQUEST_RECORD = '{"type":"api-request';

async function transcriptPath(sessionId) {
  if (!SESSION_ID.test(sessionId)) return null;
  const root = join(
    process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"),
    "projects",
  );
  for (const dir of await readdir(root).catch(() => [])) {
    const path = join(root, dir, `${sessionId}.jsonl`);
    if (
      await stat(path).then(
        (s) => s.isFile(),
        () => false,
      )
    )
      return path;
  }
  return null;
}

async function conversationEntries(path) {
  const entries = [];
  const lines = createInterface({
    input: createReadStream(path, { encoding: "utf8" }),
    crlfDelay: Infinity,
  });
  for await (const line of lines) {
    if (line === "" || line.startsWith(REQUEST_RECORD)) continue;
    try {
      entries.push(JSON.parse(line));
    } catch {}
  }
  return entries;
}

function isCompactBoundary(entry) {
  return entry?.type === "system" && entry.subtype === "compact_boundary";
}

async function messagesOfEntries(sdk, sessionId, entries) {
  const summaries = new Set(
    entries.filter((e) => e?.isCompactSummary === true).map((e) => e.uuid),
  );
  const messages = [];
  let from = 0;
  for (let at = 0; at <= entries.length; at++) {
    if (at < entries.length && !isCompactBoundary(entries[at])) continue;
    const part = entries.slice(from, at);
    from = at;
    if (part.length === 0) continue;
    const read = await sdk.getSessionMessages(sessionId, {
      sessionStore: { append: async () => {}, load: async () => part },
    });
    for (const message of read)
      if (!summaries.has(message.uuid)) messages.push(message);
  }
  return messages;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the Claude Code session-history provider: a
 * Session's whole conversation as the ACP frames the adapter replays, read from
 * Claude Code's transcript with no `claude` process. The transcript also holds
 * a record of every model request, often most of its bytes and none of the
 * conversation, so those lines are skipped unparsed and the rest goes to the
 * SDK's own reader, which gives the same messages. That reader returns only
 * what follows the last compaction, while the transcript keeps everything
 * before it. So the entries go to it one part per compaction, from one
 * compaction boundary to the next, and the parts are joined in order; the
 * summary Claude Code writes for itself at each compaction is left out, since
 * the messages it stands for are there. The runtime asks for the
 * whole history once, when a Session has no Replay Log of its own, and serves
 * every later open and page from that log. Asked with `{ sessionId, after }`,
 * it answers only the messages newer than `after`, the time of the Replay
 * Log's last write, so a log that missed lines is filled in without a whole
 * read: a transcript no newer than that, give or take a minute, answers
 * nothing at the cost of one stat, and a newer one is read backwards only
 * as far as a few minutes before `after`. Those few minutes are converted too,
 * so a tool result finds the tool call it answers, and only the frames newer
 * than `after` are returned.
 */
export async function loadHistory(input) {
  if (typeof input === "object" && input !== null)
    return historyAfter(
      String(input.sessionId),
      String(input.after),
      input.cutOff === true,
    );
  const sessionId = input;
  const { agent, sdk } = await modulesPromise;

  const info = await sdk.getSessionInfo(sessionId).catch(() => undefined);
  if (!info) throw new Error(`unknown session ${sessionId}`);

  const path = await transcriptPath(sessionId);
  const messages = path
    ? await messagesOfEntries(sdk, sessionId, await conversationEntries(path))
    : await sdk.getSessionMessages(sessionId);
  return framesOf(agent, sessionId, messages);
}

const NEWER_BY_MS = 60_000;
const CONTEXT_MS = 5 * 60_000;
const BACKWARD_CHUNK_BYTES = 256 * 1024;

async function entriesSince(path, fromMs) {
  const handle = await open(path, "r");
  try {
    const entries = [];
    let end = (await handle.stat()).size;
    let carry = Buffer.alloc(0);
    const take = (line) => {
      if (line === "" || line.startsWith(REQUEST_RECORD)) return true;
      let entry;
      try {
        entry = JSON.parse(line);
      } catch {
        return true;
      }
      entries.push(entry);
      const at = Date.parse(entry.timestamp ?? "");
      return !(Number.isFinite(at) && at < fromMs);
    };
    while (end > 0) {
      const from = Math.max(0, end - BACKWARD_CHUNK_BYTES);
      const chunk = Buffer.alloc(end - from);
      await handle.read(chunk, 0, chunk.length, from);
      let buf = Buffer.concat([chunk, carry]);
      let stop = buf.length;
      for (let i = buf.length - 1; i >= 0; i--) {
        if (buf[i] !== 0x0a) continue;
        if (!take(buf.subarray(i + 1, stop).toString("utf8")))
          return entries.reverse();
        stop = i;
      }
      carry = Buffer.from(buf.subarray(0, stop));
      end = from;
    }
    take(carry.toString("utf8"));
    return entries.reverse();
  } finally {
    await handle.close().catch(() => {});
  }
}

async function historyAfter(sessionId, after, cutOff = false) {
  const afterMs = Date.parse(after);
  if (!SESSION_ID.test(sessionId) || !Number.isFinite(afterMs)) return [];
  const path = await transcriptPath(sessionId);
  if (!path) return [];
  const slack = cutOff ? 0 : NEWER_BY_MS;
  if ((await stat(path)).mtimeMs <= afterMs + slack) return [];
  const { agent, sdk } = await modulesPromise;
  const entries = await entriesSince(path, afterMs - CONTEXT_MS);
  const messages = await messagesOfEntries(sdk, sessionId, entries);
  return framesOf(agent, sessionId, messages).filter((line) => {
    const at = JSON.parse(line).params?._meta?.platform?.at;
    return typeof at === "string" && Date.parse(at) > afterMs;
  });
}
