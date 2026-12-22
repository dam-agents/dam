import type {
  ContentChunk,
  StopReason,
  ToolCall,
  ToolCallContent,
  ToolCallUpdate,
} from "@agentclientprotocol/sdk";
import { resultObjectTexts, terminalOutputPart } from "agent-runtime-api";
import type {
  PlatformReplayTurnMeta,
  PlatformUndeliveredPrompt,
  PromptBlock,
  QueuedPrompt,
} from "api-server-api";
import { chatFormFixAttemptOf } from "api-server-api/chat-forms";

import type {
  Message,
  MessagePart,
  ToolChip,
  ToolContent,
} from "../../types.js";
import { describeJsonRpcError } from "./errors.js";
import { PLUMBING_TAGS } from "./plumbing-tags.js";
import type { AcpUpdate, FrameMeta } from "./types.js";

const OUTPUT_LIMIT_STOP_REASON: StopReason = "max_tokens";

function isOutputLimitStop(stopReason: string | undefined): boolean {
  return stopReason === OUTPUT_LIMIT_STOP_REASON;
}

const PLUMBING_RE = new RegExp(
  `<(${PLUMBING_TAGS.join("|")})(?:\\s[^>]*(?<!/))?>[\\s\\S]*?<\\/\\1>`,
  "g",
);
/**
 * UNIT_BOUNDARY_DESCRIPTION: A user's message without the framing blocks the
 * platform and the harness wrap around a turn, each a whole block from its
 * opening tag, attributes allowed, to its closing tag. A tag that is not
 * closed, or closes itself, stays as text, since the person may have typed
 * it.
 */
export function stripPlumbing(raw: string): string {
  return raw.replace(PLUMBING_RE, "").trim();
}

const INTERRUPT_MARKER_RE = /^\[Request interrupted by user[^\]]*\]$/;

function mapToolContent(
  content: ToolCallContent[] | undefined | null,
): ToolContent[] | undefined {
  return content?.flatMap((c): ToolContent[] => {
    if (c.type === "diff")
      return [
        {
          type: "diff",
          path: c.path,
          oldText: c.oldText ?? null,
          newText: c.newText,
        },
      ];
    if (c.type === "content" && c.content.type === "text" && c.content.text)
      return [{ type: "content", text: c.content.text }];
    return [];
  });
}

const TERMINAL_TEXT_LIMIT = 50 * 1024;

function withTerminalPart(
  previous: ToolContent[] | undefined,
  part: string,
): ToolContent[] {
  const blocks = previous ?? [];
  const last = blocks[blocks.length - 1];
  const kept = last?.type === "terminal" ? blocks.slice(0, -1) : blocks;
  const text = `${last?.type === "terminal" ? last.text : ""}${part}`;
  return [
    ...kept,
    { type: "terminal", text: text.slice(-TERMINAL_TEXT_LIMIT) },
  ];
}

function adapterOutput(
  u: ToolCall | ToolCallUpdate,
  previous: ToolContent[] | undefined,
): ToolContent[] | undefined {
  const results = resultObjectTexts(u);
  if (results.length > 0)
    return results.map((text) => ({ type: "content", text }));
  const part = terminalOutputPart(u);
  return part === null ? undefined : withTerminalPart(previous, part);
}

const EMBEDDED_RE =
  /<context\s+ref="file:\/\/\/([^"]+)">[\s\S]*?<\/context>|\[@([^\]]+)\]\(file:\/\/\/([^)]+)\)|<context>([\s\S]*?)<\/context>|<new-messages>([\s\S]*?)<\/new-messages>/g;
const SPEAKER_LINE_RE = /^\[ts [^\]]+\] <@[^>]+>: |^\[@[^\]]+\] /;

function steeredMessages(block: string): string[] {
  const lines = block.split("\n");
  const first = lines.findIndex((line) => SPEAKER_LINE_RE.test(line));
  if (first === -1) return [block.trim()].filter(Boolean);
  const messages: string[] = [];
  for (const line of lines.slice(first)) {
    if (SPEAKER_LINE_RE.test(line)) messages.push(line);
    else messages[messages.length - 1] += `\n${line}`;
  }
  return messages.map((m) => m.trim());
}

function parseUserText(text: string): MessagePart[][] {
  const bubbles: MessagePart[][] = [[]];
  const pushText = (seg: string) => {
    const trimmed = seg.trim();
    if (trimmed)
      bubbles[bubbles.length - 1].push({ kind: "text", text: trimmed });
  };
  let last = 0;
  for (const m of text.matchAll(EMBEDDED_RE)) {
    pushText(text.slice(last, m.index));
    const [, ref, mention, mentionPath, history, steered] = m;
    if (history !== undefined) {
      bubbles[bubbles.length - 1].push({
        kind: "history",
        text: history.trim(),
      });
    } else if (steered !== undefined) {
      bubbles.push(
        ...steeredMessages(steered).map((t): MessagePart[] => [
          { kind: "text", text: t },
        ]),
        [],
      );
    } else {
      bubbles[bubbles.length - 1].push({
        kind: "file",
        name: ref ?? mention ?? mentionPath,
        mimeType: "",
      });
    }
    last = m.index + m[0].length;
  }
  pushText(text.slice(last));
  const filled = bubbles.filter((b) => b.length > 0);
  return filled.length > 0 ? filled : [[{ kind: "text", text }]];
}

export function applyUpdate(
  messages: Message[],
  update: AcpUpdate,
  frame: FrameMeta = {},
): Message[] {
  const { telemetryPromptId, model, stopReason } = frame;
  const next = applyUpdateOf(messages, update, frame);
  const named =
    telemetryPromptId === undefined
      ? next
      : stampActiveReply(next, "telemetryPromptId", telemetryPromptId);
  const modelled =
    model === undefined ? named : stampActiveReply(named, "model", model);
  return isOutputLimitStop(stopReason)
    ? stampActiveReply(modelled, "stoppedAtOutputLimit", true)
    : modelled;
}

function applyUpdateOf(
  messages: Message[],
  update: AcpUpdate,
  { at, telemetryPromptId, turnId, block }: FrameMeta,
): Message[] {
  switch (update.sessionUpdate) {
    case "platform_turn_ended": {
      const end: ReplyClose = {
        at,
        telemetryPromptId,
        interruption:
          update.error &&
          describeJsonRpcError(update.error.message, update.error.details),
        model: update.model,
        stopped: update.stopReason === "cancelled",
        stoppedAtOutputLimit: isOutputLimitStop(update.stopReason),
        chatFormFix: update.chatFormFix,
      };
      return update.turnId === undefined
        ? closeActiveAssistant(messages, end)
        : closeTurn(messages, update.turnId, end);
    }

    case "platform_prompt_accepted": {
      const confirmed = withConfirmedSend(messages, update.promptId);
      if (update.steered) return withSteeredSend(confirmed, update.promptId);
      if (!update.queued)
        return setQueuedByPromptId(confirmed, update.promptId, false);
      return waitsBehindAnotherReply(confirmed, update.promptId) &&
        !enteredConversation(confirmed, update.promptId)
        ? setQueuedByPromptId(confirmed, update.promptId, true)
        : confirmed;
    }

    case "platform_prompt_started":
      return withReplyPlaceholder(
        setQueuedByPromptId(
          withConfirmedSend(messages, update.promptId),
          update.promptId,
          false,
        ),
        update.promptId,
      );

    case "platform_clipped_replay":
      return appendClippedMarker(messages, update.older);

    case "user_message_chunk":
      return handleUserChunk(messages, update, at, block);

    case "agent_message_chunk":
      return handleAgentChunk(messages, update, "text", at, turnId);

    case "agent_thought_chunk":
      return handleAgentChunk(messages, update, "thought", at, turnId);

    case "tool_call":
      return handleToolCall(messages, update, at, turnId);

    case "tool_call_update":
      return handleToolCallUpdate(messages, update, at);

    default:
      return messages;
  }
}

function waitsBehindAnotherReply(
  messages: Message[],
  promptId: string,
): boolean {
  return messages.some(
    (m) => m.role === "assistant" && m.streaming && m.promptId !== promptId,
  );
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: A sent message and its reply wait as "sending"
 * or "waking" until the runtime confirms it has the message
 * (`platform/promptAccepted` or `platform/promptStarted`). The person's
 * message says it is on its way, and the reply and the session's row show
 * nothing of the agent's yet, so neither claims the agent works on a message
 * it does not have.
 */
function withConfirmedSend(messages: Message[], promptId: string): Message[] {
  const ofSend = (m: Message) =>
    m.unconfirmed !== undefined &&
    (m.promptId === promptId || (m.role === "user" && m.id === promptId));
  if (!messages.some(ofSend)) return messages;
  return messages.map((m) => {
    if (!ofSend(m)) return m;
    const { unconfirmed: _sent, ...rest } = m;
    return rest;
  });
}

export function hasWorkingReply(messages: Message[]): boolean {
  return messages.some(
    (m) =>
      m.role === "assistant" &&
      m.streaming &&
      !(m.unconfirmed !== undefined && m.parts.length === 0),
  );
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Whether a prompt's message is already in the
 * conversation. The runtime echoes a prompt where its turn starts or its steer
 * lands, and that echo replaces the sender's own copy, so a user message with
 * the prompt's id that the runtime wrote, or that was steered in, has
 * started. The runtime says it queued a prompt only once the prompt's queue
 * record is on disk, which can be after the prompt started; that late notice
 * must not send a started prompt back to the queue.
 */
function enteredConversation(messages: Message[], promptId: string): boolean {
  return messages.some(
    (m) =>
      m.role === "user" &&
      m.id === promptId &&
      (m.sentHere !== true || m.steered === true),
  );
}

function setQueuedByPromptId(
  messages: Message[],
  promptId: string,
  queued: boolean,
): Message[] {
  return messages.map((m) => {
    if (m.promptId === promptId && m.streaming && m.parts.length === 0)
      return { ...m, queued };
    if (m.role === "user" && m.id === promptId && m.queued !== queued)
      return { ...m, queued };
    return m;
  });
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: A steered prompt joins the running turn where it
 * was injected and opens no reply of its own: the sent message drops its
 * placeholder, and the turn continues below it.
 */
function withSteeredSend(messages: Message[], promptId: string): Message[] {
  const marked = messages.flatMap((m): Message[] => {
    if (m.role === "user" && m.id === promptId)
      return [{ ...m, steered: true, queued: false }];
    return isPlaceholder(m) && m.promptId === promptId ? [] : [m];
  });
  return continueTurnBelow(marked, promptId) ?? marked;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Once a message is steered into a running turn,
 * the agent reads it before anything it writes next, so the turn continues
 * below it: the reply above it ends (or goes, while still empty) and an empty
 * reply of the same turn opens right after the message, where the working
 * indicator now shows and the turn's next output lands. A reply that has no
 * output yet is known by its prompt's id, which names its turn. Null when no
 * running reply above the message belongs to a known turn.
 */
function continueTurnBelow(
  messages: Message[],
  messageId: string,
): Message[] | null {
  const at = messages.findIndex((m) => m.role === "user" && m.id === messageId);
  const running = lastIndexOf(
    messages.slice(0, Math.max(at, 0)),
    (m) =>
      m.role === "assistant" &&
      m.streaming &&
      !m.queued &&
      (m.turnId ?? m.promptId) !== undefined,
  );
  if (at === -1 || running === -1) return null;
  const reply = messages[running]!;
  const continued: Message = {
    id: crypto.randomUUID(),
    role: "assistant",
    parts: [],
    streaming: true,
    turnId: reply.turnId ?? reply.promptId,
  };
  return messages.flatMap((m, i): Message[] => {
    if (i === running)
      return hasAgentContent(m) ? [{ ...m, streaming: false }] : [];
    return i === at ? [m, continued] : [m];
  });
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: A message sent while the agent answers is shown
 * in the queue below the conversation, not in it, until it starts: the user
 * message and its empty reply placeholder are queued sends.
 */
export function isQueuedSend(m: Message): boolean {
  if (m.queued !== true) return false;
  return m.role === "user" || (m.streaming && m.parts.length === 0);
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Whether a message sent now must wait in the
 * queue. Only when the chat is sure the session is idle — no reply streaming,
 * nothing in the runtime's queue, no earlier send still waiting — does a sent
 * message show as sent at once; otherwise it joins the queue first and moves
 * into the conversation when the runtime starts or steers it.
 */
export function sendWaits(
  messages: Message[],
  queue: readonly QueuedPrompt[],
): boolean {
  return (
    queue.length > 0 ||
    messages.some(
      (m) => isQueuedSend(m) || (m.role === "assistant" && m.streaming),
    )
  );
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Whether the session has nothing yet, so the chat
 * shows the new-session hero. A send the runtime queues leaves the transcript
 * for the queue below it (`platform/queueChanged`); a new session's first
 * prompt waits there while its harness settings apply, and it still counts.
 */
export function conversationEmpty(
  messages: readonly Message[],
  queue: readonly QueuedPrompt[],
): boolean {
  return messages.length === 0 && queue.length === 0;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The sender's own bubbles for a prompt the runtime
 * queued give way to the queue, which renders it for every viewer alike.
 */
export function withoutQueuedSends(
  messages: Message[],
  items: QueuedPrompt[],
): Message[] {
  const idsOf = (starting: boolean) =>
    new Set(
      items.flatMap((item) =>
        item.promptId === null || (item.starting === true) !== starting
          ? []
          : [item.promptId],
      ),
    );
  const queued = idsOf(false);
  const starting = idsOf(true);
  if (queued.size === 0 && starting.size === 0) return messages;
  return messages
    .filter(
      (m) =>
        !(m.role === "user" && queued.has(m.id)) &&
        !(
          m.role === "assistant" &&
          m.promptId !== undefined &&
          queued.has(m.promptId) &&
          m.parts.length === 0
        ),
    )
    .map((m) =>
      m.queued === true &&
      (starting.has(m.id) ||
        (m.promptId !== undefined && starting.has(m.promptId)))
        ? { ...m, queued: false }
        : m,
    );
}

function withReplyPlaceholder(
  messages: Message[],
  promptId: string,
): Message[] {
  if (messages.some((m) => m.promptId === promptId)) return messages;
  return insertAboveWaiting(messages, [
    {
      id: crypto.randomUUID(),
      role: "assistant",
      parts: [],
      streaming: true,
      promptId,
    },
  ]);
}

function appendNotice(messages: Message[], text: string): Message[] {
  return [
    ...messages,
    {
      id: crypto.randomUUID(),
      role: "assistant",
      parts: [{ kind: "text", text }],
      streaming: false,
      notice: true,
    },
  ];
}

function appendClippedMarker(
  messages: Message[],
  older: string | undefined,
): Message[] {
  if (older === undefined) {
    return appendNotice(messages, "Older conversation not loaded");
  }
  return [
    ...messages,
    {
      id: crypto.randomUUID(),
      role: "assistant",
      parts: [{ kind: "text", text: "Older messages not shown" }],
      streaming: false,
      notice: true,
      loadOlderBefore: older,
    },
  ];
}

export function finalizeAllStreaming(messages: Message[]): Message[] {
  return messages.map(finalizeStreaming);
}

export function finalizeRunningReply(messages: Message[]): Message[] {
  return messages.map((m) => (m.queued ? m : finalizeStreaming(m)));
}

const UNDELIVERED_MESSAGE = "Not delivered — this never reached the agent.";

function textOf({ blocks }: { blocks: PromptBlock[] }): string {
  return blocks
    .flatMap((b) => (b.type === "text" ? [b.text] : []))
    .join("\n\n");
}

export function fileChipOf(link: {
  name: string;
  mimeType?: string | null;
  size?: number | null;
}): MessagePart {
  return {
    kind: "file",
    name: link.name,
    mimeType: link.mimeType ?? "",
    ...(typeof link.size === "number" && { size: link.size }),
  };
}

export function partsOf(record: { blocks: PromptBlock[] }): MessagePart[] {
  const parts: MessagePart[] = [];
  for (const block of record.blocks) {
    if (block.type === "image")
      parts.push({
        kind: "image",
        data: block.data,
        mimeType: block.mimeType,
      });
    else if (block.type === "resource_link") parts.push(fileChipOf(block));
  }
  const text = textOf(record);
  if (text) parts.push({ kind: "text", text });
  return parts.length > 0 ? parts : [{ kind: "text", text: "" }];
}

export function resendOf(record: PlatformUndeliveredPrompt): {
  text: string;
  blocks: PlatformUndeliveredPrompt["blocks"];
} {
  return { text: textOf(record), blocks: record.blocks };
}

function undeliveredError(record: PlatformUndeliveredPrompt): Message["error"] {
  const reason = record.reason ?? UNDELIVERED_MESSAGE;
  const lost = record.droppedAttachments;
  return {
    message:
      lost.length === 0
        ? reason
        : `${reason} Sending it again will not include ${lost.join(", ")} — attach again to send ${lost.length === 1 ? "it" : "them"} too.`,
    retryWith: {
      text: textOf(record),
      ...(record.blocks.length > 0 ? { blocks: record.blocks } : {}),
      firstSentAt: record.recordedAt,
    },
  };
}

function undeliveredBubble(record: PlatformUndeliveredPrompt): Message {
  return {
    id: record.id,
    role: "user",
    parts: partsOf(record),
    streaming: false,
    error: undeliveredError(record),
  };
}

function isVestigialPlaceholder(m: Message | undefined): boolean {
  return (
    m !== undefined &&
    m.role === "assistant" &&
    m.parts.length === 0 &&
    (m.queued === true || !m.streaming)
  );
}

function markUndelivered(
  messages: Message[],
  records: Map<string, PlatformUndeliveredPrompt>,
): Message[] {
  const out: Message[] = [];
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i]!;
    const record = m.role === "user" ? records.get(m.id) : undefined;
    if (record === undefined) {
      out.push(m);
      continue;
    }
    out.push(m.error ? m : { ...m, error: undeliveredError(record) });
    if (isVestigialPlaceholder(messages[i + 1])) i += 1;
  }
  return out;
}

export function dropSuperseded(messages: Message[], ids: string[]): Message[] {
  if (ids.length === 0) return messages;
  const gone = new Set(ids);
  const out: Message[] = [];
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i]!;
    if (m.role === "user" && gone.has(m.id)) {
      if (isVestigialPlaceholder(messages[i + 1])) i += 1;
      continue;
    }
    out.push(m);
  }
  return out;
}

export function heldStillUndelivered(
  held: PlatformUndeliveredPrompt[],
  replayed: Message[],
  superseded: string[],
): PlatformUndeliveredPrompt[] {
  return held.filter(
    (r) =>
      !superseded.includes(r.id) &&
      !replayed.some((m) => m.role === "user" && m.id === r.id),
  );
}

export function appendUndelivered(
  messages: Message[],
  records: PlatformUndeliveredPrompt[],
): Message[] {
  if (records.length === 0) return messages;
  /* UNIT_BOUNDARY_DESCRIPTION: the runtime and this browser each record a prompt the harness refused, under the prompt's own id, so one message is one bubble and not two; the later record wins, which is the one this browser kept with its reason. */
  const unique = [...new Map(records.map((r) => [r.id, r])).values()];
  const marked = markUndelivered(
    messages,
    new Map(unique.map((r) => [r.id, r])),
  );
  const fresh = unique
    .filter((r) => !messages.some((m) => m.id === r.id))
    .sort((a, b) => a.recordedAt.localeCompare(b.recordedAt));
  if (fresh.length === 0) return marked;
  return [...marked, ...fresh.map(undeliveredBubble)];
}

export function settleReplay(
  messages: Message[],
  { turnInFlight }: { turnInFlight: boolean },
): Message[] {
  return turnInFlight ? messages : finalizeAllStreaming(messages);
}

/* UNIT_BOUNDARY_DESCRIPTION: a turn the load says is running may not have written anything yet, its reply still a thought away, so the history ends at the prompt; the working reply the sender saw right after sending is added back, and the reply's first output fills it, so a return never shows a running turn as finished. */
export function withWorkingReply(
  messages: Message[],
  turnInFlight: boolean,
): Message[] {
  if (!turnInFlight) return messages;
  const last = messages[messages.length - 1];
  if (last?.role === "assistant" && last.streaming) return messages;
  return [
    ...messages,
    { id: crypto.randomUUID(), role: "assistant", parts: [], streaming: true },
  ];
}

export function appendInterruptedNotice(
  messages: Message[],
  turn: PlatformReplayTurnMeta | undefined,
): Message[] {
  if (turn?.interruptedAt === undefined || turn.inFlight) return messages;
  return appendNotice(
    messages,
    turn.interruptedByStop
      ? "This conversation was interrupted when the agent was stopped, restarted or moved, and is resuming automatically — the agent will pick the task back up."
      : "This conversation was interrupted by an unexpected restart (often out of memory) and is resuming automatically — the agent will pick the task back up.",
  );
}

function finalizeStreaming(m: Message): Message {
  return m.role === "assistant" && m.streaming
    ? { ...m, streaming: false, queued: false }
    : m;
}

export function failQueuedOnDisconnect(messages: Message[]): Message[] {
  return messages.flatMap<Message>((m) => {
    const ourEmptyQueued =
      m.role === "assistant" &&
      m.streaming &&
      m.queued &&
      m.promptId !== undefined &&
      m.parts.length === 0;
    if (ourEmptyQueued && !m.retryWith) return [];
    return [finalizeStreaming(m)];
  });
}

export function mergeLocalFailures(
  rebuilt: Message[],
  previous: Message[],
): Message[] {
  const carried = previous.filter(
    (m) =>
      m.role === "user" &&
      m.error?.retryWith &&
      !rebuilt.some((r) => r.id === m.id),
  );
  return carried.length === 0 ? rebuilt : [...rebuilt, ...carried];
}

export function hasStreamingAssistant(messages: Message[]): boolean {
  return messages.some((m) => m.role === "assistant" && m.streaming);
}

export function hasAgentContent(m: Message): boolean {
  return m.parts.some((p) => p.kind !== "verdict");
}

function markTurnSentBack(messages: Message[], attempt: number): Message[] {
  let turnStart = messages.length;
  while (turnStart > 0 && messages[turnStart - 1].role !== "user")
    turnStart -= 1;
  return messages.map((m, i) =>
    i >= turnStart && m.role === "assistant" && !m.notice
      ? { ...m, chatFormFix: attempt }
      : m,
  );
}

function handleUserChunk(
  messages: Message[],
  u: ContentChunk,
  at?: string,
  block?: number,
): Message[] {
  const queued = u._meta?.queued === true;
  const steered = u._meta?.steered === true;
  const mid = u.messageId ?? null;

  let bubbles: MessagePart[][] | null = null;
  if (u.content.type === "text") {
    const fix = chatFormFixAttemptOf(u.content.text);
    const txt = stripPlumbing(u.content.text);
    if (fix !== null && !txt && !queued)
      return markTurnSentBack(closeActiveAssistant(messages), fix);
    if (INTERRUPT_MARKER_RE.test(txt))
      return markLastReplyStopped(closeActiveAssistant(messages));
    if (txt) bubbles = parseUserText(txt);
  } else if (u.content.type === "image") {
    bubbles = [
      [{ kind: "image", data: u.content.data, mimeType: u.content.mimeType }],
    ];
  } else if (u.content.type === "resource_link") {
    bubbles = [[fileChipOf(u.content)]];
  }

  if (bubbles === null)
    return queued ? messages : closeActiveAssistant(messages);

  if (queued) return appendQueuedUser(messages, mid, bubbles.flat(), at);

  if (block !== undefined && mid !== null && messages.some((m) => m.id === mid))
    return withBatchBubble(messages, mid, bubbles.flat(), at, steered);

  if (steered && mid !== null) {
    if (messages.some((m) => m.id === mid))
      return appendOrExtendUser(messages, mid, bubbles.flat(), at, true);
    const echoed = appendOrExtendUser(messages, mid, bubbles.flat(), at, true);
    const continued = continueTurnBelow(echoed, mid);
    if (continued !== null) return continued;
  }

  return bubbles.reduce(
    (acc, parts, i) =>
      appendOrExtendUser(
        acc,
        i === 0 ? mid : mid && `${mid}:${i}`,
        parts,
        at,
        steered,
      ),
    closeActiveAssistant(messages),
  );
}

function handleAgentChunk(
  messages: Message[],
  u: ContentChunk,
  kind: "text" | "thought",
  at?: string,
  turnId?: string,
): Message[] {
  const messageId = kind === "text" ? (u.messageId ?? undefined) : undefined;
  if (u.content.type === "text") {
    const txt = u.content.text;
    if (!txt) return messages;
    return appendAgentParts(
      messages,
      [{ kind, text: txt, ...(u.messageId && { messageId: u.messageId }) }],
      at,
      turnId,
      messageId,
    );
  }
  if (u.content.type === "image") {
    return appendAgentParts(
      messages,
      [{ kind: "image", data: u.content.data, mimeType: u.content.mimeType }],
      at,
      turnId,
      messageId,
    );
  }
  return messages;
}

function handleToolCall(
  messages: Message[],
  u: ToolCall,
  at?: string,
  turnId?: string,
): Message[] {
  const existingIdx = findToolIdx(messages, u.toolCallId);
  if (existingIdx !== null) return patchToolChip(messages, existingIdx, u, at);
  const content = mapToolContent(u.content);
  const chip: ToolChip = {
    kind: "tool",
    toolCallId: u.toolCallId,
    title: u.title,
    status: cutBySteer(u) ? "cancelled" : (u.status ?? "pending"),
    content: content?.length
      ? content
      : (adapterOutput(u, undefined) ?? content),
    toolKind: u.kind,
    description: toolDescription(u.rawInput),
  };
  return appendAgentParts(messages, [chip], at, turnId);
}

function handleToolCallUpdate(
  messages: Message[],
  u: ToolCallUpdate,
  at?: string,
): Message[] {
  const existingIdx = findToolIdx(messages, u.toolCallId);
  if (existingIdx === null) return messages;
  return patchToolChip(messages, existingIdx, u, at);
}

function findToolIdx(
  messages: Message[],
  toolCallId: string | undefined,
): number | null {
  if (!toolCallId) return null;
  for (let i = 0; i < messages.length; i++) {
    if (
      messages[i].parts.some(
        (p) => p.kind === "tool" && p.toolCallId === toolCallId,
      )
    )
      return i;
  }
  return null;
}

function toolDescription(rawInput: unknown): string | undefined {
  if (typeof rawInput !== "object" || rawInput === null) return undefined;
  const description = (rawInput as { description?: unknown }).description;
  return typeof description === "string" && description.trim()
    ? description.trim()
    : undefined;
}

function patchToolChip(
  messages: Message[],
  idx: number,
  u: ToolCall | ToolCallUpdate,
  at?: string,
): Message[] {
  const content = mapToolContent(u.content);
  return messages.map((m, i) =>
    i !== idx
      ? m
      : {
          ...m,
          ...(at !== undefined && m.streaming && { at }),
          parts: m.parts.map((p) =>
            p.kind === "tool" && p.toolCallId === u.toolCallId
              ? {
                  ...p,
                  status: cutBySteer(u) ? "cancelled" : (u.status ?? p.status),
                  title: u.title ?? p.title,
                  content: content?.length
                    ? content
                    : (adapterOutput(u, p.content) ?? p.content),
                  toolKind: u.kind ?? p.toolKind,
                  description: toolDescription(u.rawInput) ?? p.description,
                }
              : p,
          ),
        },
  );
}

function cutBySteer(u: ToolCall | ToolCallUpdate): boolean {
  const platform = (u._meta as { platform?: { cutBySteer?: unknown } } | null)
    ?.platform;
  return platform?.cutBySteer === true;
}

function appendAgentParts(
  messages: Message[],
  newParts: MessagePart[],
  at: string | undefined,
  turnId: string | undefined,
  messageId?: string,
): Message[] {
  return turnId === undefined
    ? appendToActive(messages, newParts, at, messageId)
    : appendToTurn(messages, newParts, at, turnId, messageId);
}

function lastIndexOf(
  messages: Message[],
  match: (m: Message) => boolean,
): number {
  for (let i = messages.length - 1; i >= 0; i--)
    if (match(messages[i]!)) return i;
  return -1;
}

function isPlaceholder(m: Message | undefined): boolean {
  return (
    m !== undefined &&
    m.role === "assistant" &&
    m.streaming &&
    m.parts.length === 0 &&
    !m.notice
  );
}

function isUndelivered(m: Message | undefined): boolean {
  return m?.role === "user" && m.error?.retryWith !== undefined;
}

function isPending(messages: Message[], i: number): boolean {
  const m = messages[i];
  return (
    isPlaceholder(m) ||
    isUndelivered(m) ||
    (m?.role === "user" && isPlaceholder(messages[i + 1]))
  );
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Adds a sent message and its reply's placeholder
 * to the chat. A new message goes to the end. A retry replaces the
 * undelivered message it resends and keeps its place among the messages the
 * agent does not have yet: it goes ahead of the undelivered and queued ones
 * after it, and below everything the agent already took.
 */
export function withSentPrompt(
  messages: Message[],
  sent: Message[],
  retryOf: string | undefined,
): Message[] {
  const original = messages.findIndex((m) => m.id === retryOf);
  if (original === -1) return [...messages, ...sent];
  const others = messages.filter((m) => m.id !== retryOf);
  return insertAboveWaiting(others, sent, original);
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Puts messages in the chat above the undelivered
 * and queued ones at its end, which stay at the bottom, and never above the
 * given index.
 */
function insertAboveWaiting(
  messages: Message[],
  added: Message[],
  from = 0,
): Message[] {
  let at = messages.length;
  while (
    at > from &&
    (isUndelivered(messages[at - 1]) || isQueuedSend(messages[at - 1]!))
  )
    at -= 1;
  return [...messages.slice(0, at), ...added, ...messages.slice(at)];
}

function pendingTailStart(messages: Message[]): number {
  let i = messages.length;
  while (i > 0 && isPending(messages, i - 1)) i -= 1;
  return i;
}

function placeholderFor(messages: Message[], turnId: string): number {
  return messages.findIndex(
    (m, i) =>
      isPlaceholder(m) &&
      m.turnId === undefined &&
      (m.promptId === turnId || messages[i - 1]?.id === turnId),
  );
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Places a turn's output by the turn it belongs to
 * and by when it arrives. It joins the turn's open bubble only while nothing
 * but waiting or undelivered prompts came after that bubble; otherwise it
 * fills the placeholder its own prompt left, or opens a new bubble at the end,
 * ahead of the prompts still waiting or undelivered. A reply therefore never
 * lands above a newer message, and output of a turn nobody prompted shows as
 * the latest message.
 */
function appendToTurn(
  messages: Message[],
  newParts: MessagePart[],
  at: string | undefined,
  turnId: string,
  messageId?: string,
): Message[] {
  const fill = (i: number) =>
    messages.map((m, j) =>
      j === i
        ? {
            ...m,
            ...(at !== undefined && { at }),
            ...(messageId !== undefined && { lastMessageId: messageId }),
            parts: mergeParts(m.parts, newParts),
            streaming: true,
            queued: false,
            turnId,
          }
        : m,
    );
  const own = lastIndexOf(
    messages,
    (m) => m.role === "assistant" && m.streaming && m.turnId === turnId,
  );
  if (own !== -1 && pendingTailStart(messages) <= own + 1) return fill(own);
  const slot = placeholderFor(messages, turnId);
  if (slot !== -1) return fill(slot);
  const settled =
    own === -1
      ? messages
      : messages.map((m, i) => (i === own ? { ...m, streaming: false } : m));
  const fresh: Message = {
    id: crypto.randomUUID(),
    role: "assistant",
    parts: mergeParts([], newParts),
    streaming: true,
    turnId,
    ...(at !== undefined && { at }),
    ...(messageId !== undefined && { lastMessageId: messageId }),
  };
  const insertAt = pendingTailStart(settled);
  return [...settled.slice(0, insertAt), fresh, ...settled.slice(insertAt)];
}

function closeTurn(
  messages: Message[],
  turnId: string,
  end: ReplyClose,
): Message[] {
  const owned = (m: Message) =>
    m.role === "assistant" &&
    (m.turnId === turnId || (m.promptId === turnId && m.parts.length === 0));
  const last = lastIndexOf(messages, owned);
  if (last === -1) return messages;
  const toolStatus = endedToolStatus(end);
  return messages.map((m, i) => {
    const tools =
      toolStatus !== null && owned(m)
        ? { ...m, parts: settleRunningTools(m.parts, toolStatus) }
        : m;
    const settled =
      end.chatFormFix !== undefined && owned(m)
        ? { ...tools, chatFormFix: end.chatFormFix }
        : tools;
    if (i === last)
      return {
        ...settled,
        ...(end.at !== undefined && { at: end.at }),
        ...(end.telemetryPromptId !== undefined && {
          telemetryPromptId: end.telemetryPromptId,
        }),
        ...(end.model !== undefined && { model: end.model }),
        ...(end.interruption !== undefined &&
          hasAgentContent(m) && { error: { message: end.interruption } }),
        ...(end.stopped && { stopped: true }),
        ...(end.stoppedAtOutputLimit &&
          hasAgentContent(m) && { stoppedAtOutputLimit: true }),
        streaming: false,
        queued: false,
      };
    return owned(m) && m.streaming ? { ...settled, streaming: false } : settled;
  });
}

interface ActiveTarget {
  idx: number;
  promote: boolean;
}

function findActiveAssistant(messages: Message[]): ActiveTarget | null {
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m.role === "assistant" && m.streaming && !m.queued)
      return { idx: i, promote: false };
  }
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m.role === "assistant" && m.streaming && m.queued)
      return { idx: i, promote: true };
  }
  return null;
}

function appendToActive(
  messages: Message[],
  newParts: MessagePart[],
  at?: string,
  messageId?: string,
): Message[] {
  const target = findActiveAssistant(messages);
  if (target === null) {
    const newMsg: Message = {
      id: crypto.randomUUID(),
      role: "assistant",
      parts: mergeParts([], newParts),
      streaming: true,
      ...(at !== undefined && { at }),
      ...(messageId !== undefined && { lastMessageId: messageId }),
    };
    return [...messages, newMsg];
  }
  return messages.map((m, i) => {
    if (i !== target.idx) return m;
    return {
      ...m,
      ...(at !== undefined && { at }),
      ...(messageId !== undefined && { lastMessageId: messageId }),
      parts: mergeParts(m.parts, newParts),
      streaming: true,
      queued: target.promote ? false : m.queued,
    };
  });
}

function mergeParts(
  existing: MessagePart[],
  incoming: MessagePart[],
): MessagePart[] {
  const merged = [...existing];
  for (const p of incoming) {
    const last = merged[merged.length - 1];
    const sameMessage =
      (p.kind === "text" || p.kind === "thought") &&
      last?.kind === p.kind &&
      (!p.messageId || !last.messageId || p.messageId === last.messageId);
    if (sameMessage)
      merged[merged.length - 1] = { ...p, text: last.text + p.text };
    else merged.push(p);
  }
  return merged;
}

function activeReplyIndex(messages: Message[]): number {
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m.role === "assistant" && m.streaming && !m.queued) {
      if (m.promptId !== undefined && m.parts.length === 0) continue;
      return i;
    }
  }
  return -1;
}

interface ReplyClose {
  at?: string;
  telemetryPromptId?: string;
  interruption?: string;
  model?: string;
  stopped?: boolean;
  stoppedAtOutputLimit?: boolean;
  chatFormFix?: number;
}

function closeActiveAssistant(
  messages: Message[],
  {
    at,
    telemetryPromptId,
    interruption,
    model,
    stopped = false,
    stoppedAtOutputLimit,
    chatFormFix,
  }: ReplyClose = {},
): Message[] {
  const i = activeReplyIndex(messages);
  if (i === -1) return stopped ? markLastReplyStopped(messages) : messages;
  const toolStatus = endedToolStatus({ interruption, stopped });
  return messages.map((x, j) =>
    j === i
      ? {
          ...x,
          ...(at !== undefined && { at }),
          ...(telemetryPromptId !== undefined && { telemetryPromptId }),
          ...(model !== undefined && { model }),
          ...(interruption !== undefined &&
            hasAgentContent(x) && { error: { message: interruption } }),
          ...(stopped && { stopped: true }),
          ...(stoppedAtOutputLimit &&
            hasAgentContent(x) && { stoppedAtOutputLimit }),
          ...(chatFormFix !== undefined && { chatFormFix }),
          ...(toolStatus !== null && {
            parts: settleRunningTools(x.parts, toolStatus),
          }),
          streaming: false,
        }
      : x,
  );
}

function settleRunningTools(
  parts: MessagePart[],
  status: "failed" | "cancelled",
): MessagePart[] {
  return parts.map((p) =>
    p.kind === "tool" && (p.status === "in_progress" || p.status === "pending")
      ? { ...p, status }
      : p,
  );
}

function endedToolStatus(
  end: Pick<ReplyClose, "interruption" | "stopped">,
): "failed" | "cancelled" | null {
  if (end.interruption !== undefined) return "failed";
  return end.stopped ? "cancelled" : null;
}

function markLastReplyStopped(messages: Message[]): Message[] {
  const last = messages.length - 1;
  const tail = messages[last];
  if (tail?.role !== "assistant" || tail.notice) return messages;
  return messages.map((m, i) => (i === last ? { ...m, stopped: true } : m));
}

type ReplyStampKey = "telemetryPromptId" | "model" | "stoppedAtOutputLimit";

/**
 * UNIT_BOUNDARY_DESCRIPTION: a replayed frame carries facts about its reply in
 * its metadata (the harness's prompt id, the model, a stop at the output
 * limit), because a replay rebuilt from the harness's own transcript carries
 * no end-of-turn notification to name them on. The reply being streamed is
 * the one the frame belongs to, so it takes them.
 */
function stampActiveReply<K extends ReplyStampKey>(
  messages: Message[],
  key: K,
  value: NonNullable<Message[K]>,
): Message[] {
  const i = activeReplyIndex(messages);
  if (i === -1 || messages[i][key] === value) return messages;
  return messages.map((x, j) => (j === i ? { ...x, [key]: value } : x));
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Messages the agent took as one batch come back
 * from the harness's history as one user message with a text block each.
 * Each block is its own bubble, right after the batch's earlier ones, with an
 * id derived from the message's own.
 */
function withBatchBubble(
  messages: Message[],
  mid: string,
  parts: MessagePart[],
  at: string | undefined,
  steered: boolean,
): Message[] {
  const members = messages.flatMap((m, i) =>
    m.id === mid || m.id.startsWith(`${mid}:`) ? [i] : [],
  );
  const after = members[members.length - 1]! + 1;
  const bubble: Message = {
    id: `${mid}:${String(members.length)}`,
    role: "user",
    parts,
    streaming: false,
    ...(at !== undefined && { at }),
    ...(steered && { steered: true }),
  };
  return [...messages.slice(0, after), bubble, ...messages.slice(after)];
}

function appendOrExtendUser(
  messages: Message[],
  mid: string | null,
  parts: MessagePart[],
  at?: string,
  steered = false,
): Message[] {
  if (mid) {
    const idx = messages.findIndex((m) => m.id === mid);
    if (idx !== -1) {
      return messages.map((m, i) => {
        if (i !== idx) return m;
        return m.sentHere
          ? { ...m, parts, sentHere: false }
          : { ...m, parts: mergeParts(m.parts, parts) };
      });
    }
  }
  const newMsg: Message = {
    id: mid ?? crypto.randomUUID(),
    role: "user",
    parts,
    streaming: false,
    ...(at !== undefined && { at }),
    ...(steered && { steered: true }),
  };
  return insertAboveWaiting(messages, [newMsg]);
}

function appendQueuedUser(
  messages: Message[],
  mid: string | null,
  parts: MessagePart[],
  at?: string,
): Message[] {
  const n = messages.length;
  const tailAssistant = messages[n - 1];
  const tailUser = messages[n - 2];
  if (
    tailAssistant?.role === "assistant" &&
    tailAssistant.queued &&
    tailAssistant.parts.length === 0 &&
    tailUser?.role === "user" &&
    (mid === null || tailUser.id === mid)
  ) {
    return messages.map((m, i) =>
      i === n - 2 ? { ...m, parts: mergeParts(m.parts, parts) } : m,
    );
  }
  const userMsg: Message = {
    id: mid ?? crypto.randomUUID(),
    role: "user",
    parts,
    streaming: false,
    ...(at !== undefined && { at }),
  };
  const pending: Message = {
    id: crypto.randomUUID(),
    role: "assistant",
    parts: [],
    streaming: true,
    queued: true,
  };
  const parked =
    messages.length > 0 && !hasStreamingAssistant(messages)
      ? [
          ...messages,
          {
            id: crypto.randomUUID(),
            role: "assistant" as const,
            parts: [],
            streaming: true,
          },
        ]
      : messages;
  return [...parked, userMsg, pending];
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Which user messages a conversation can be
 * rewound or forked from, and the cut each one would take if the agent cannot
 * find it in its own history. Every sent message counts, a steered one too: a
 * rewrite keeps exactly what shows above the message. The fallback cut is the
 * reply just above it (its last harness message id), null for a message with
 * nothing above it, and undefined when what is above is not a reply with an id
 * — another message, or older history that is not loaded.
 */
export function rewritePointsOf(
  messages: Message[],
): Map<string, string | null | undefined> {
  const points = new Map<string, string | null | undefined>();
  let above: Message | null = null;
  let olderHidden = false;
  for (const m of messages) {
    if (m.notice) {
      olderHidden = true;
      continue;
    }
    if (m.role === "user" && !m.queued && m.error === undefined)
      points.set(m.id, fallbackCutBelow(above, olderHidden));
    above = m;
  }
  return points;
}

function fallbackCutBelow(
  above: Message | null,
  olderHidden: boolean,
): string | null | undefined {
  if (above === null) return olderHidden ? undefined : null;
  return above.role === "assistant" ? above.lastMessageId : undefined;
}
