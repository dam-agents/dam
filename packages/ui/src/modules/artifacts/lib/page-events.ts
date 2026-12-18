import { type QueuedPrompt, separateRendererBlocks } from "api-server-api";
import { match } from "ts-pattern";

import type { Message, MessagePart } from "../../../types.js";
import { withoutAgentMarkup } from "../../acp/agent-markup.js";
import { PLUMBING_TAGS } from "../../acp/plumbing-tags.js";
import {
  hasWorkingReply,
  isQueuedSend,
  stripPlumbing,
} from "../../acp/session-projection.js";
import type { FollowerSnapshot } from "../../sessions/lib/session-follower.js";

export interface PageMessage {
  id: string;
  role: "user" | "agent";
  text: string;
  streaming: boolean;
  at: string | null;
}

const PAGE_STEP_KINDS = [
  "read",
  "edit",
  "delete",
  "move",
  "search",
  "execute",
  "think",
  "fetch",
  "switch_mode",
  "other",
] as const;

export type PageStepKind = (typeof PAGE_STEP_KINDS)[number];

export type PageStepStatus =
  "pending" | "running" | "done" | "failed" | "cancelled";

export interface PageStep {
  id: string;
  messageId: string;
  title: string;
  kind: PageStepKind;
  status: PageStepStatus;
}

export interface PageQueueItem {
  promptId: string;
  text: string;
}

export type PageState =
  "idle" | "working" | "waiting-approval" | "failed" | "stopped";

export interface PageHistory {
  messages: PageMessage[];
  steps: PageStep[];
  older: string | null;
}

export interface PageView extends PageHistory {
  queue: PageQueueItem[];
  state: PageState;
}

export type PageEvent =
  | { kind: "message"; message: PageMessage }
  | { kind: "step"; step: PageStep }
  | { kind: "queue"; queue: PageQueueItem[] }
  | { kind: "state"; state: PageState };

type FollowedFacts = Pick<
  FollowerSnapshot,
  | "messages"
  | "queue"
  | "turnRunning"
  | "turnFailed"
  | "waitingApproval"
  | "status"
>;

const STEP_STATUSES: ReadonlyMap<string, PageStepStatus> = new Map([
  ["pending", "pending"],
  ["in_progress", "running"],
  ["running", "running"],
  ["completed", "done"],
  ["failed", "failed"],
  ["cancelled", "cancelled"],
]);

function joined(texts: readonly string[]): string {
  return texts.filter((t) => t !== "").join("\n\n");
}

function typedText(raw: string): string {
  const text = separateRendererBlocks(stripPlumbing(raw)).text;
  const framed = PLUMBING_TAGS.some(
    (tag) => text.includes(`<${tag}`) || text.includes(`</${tag}`),
  );
  return framed ? "" : text;
}

function partTexts(parts: readonly MessagePart[]): string[] {
  const texts: string[] = [];
  for (const part of parts) {
    if (part.kind !== "text") continue;
    const text: unknown = part.text;
    if (typeof text === "string") texts.push(text);
  }
  return texts;
}

function textParts(parts: readonly MessagePart[]): MessagePart[] {
  return partTexts(parts).map((text) => ({ kind: "text", text }));
}

function stepOf(part: MessagePart, messageId: string): PageStep[] {
  if (part.kind !== "tool") return [];
  const id: unknown = part.toolCallId;
  const title: unknown = part.title;
  const toolKind: unknown = part.toolKind;
  const status: unknown = part.status;
  if (typeof id !== "string") return [];
  return [
    {
      id,
      messageId,
      title: typeof title === "string" ? title : "",
      kind: PAGE_STEP_KINDS.find((k) => k === toolKind) ?? "other",
      status:
        (typeof status === "string" ? STEP_STATUSES.get(status) : undefined) ??
        "pending",
    },
  ];
}

function inConversation(m: Message): boolean {
  return m.notice !== true && !isQueuedSend(m);
}

function olderOf(messages: readonly Message[]): string | null {
  for (const m of messages) {
    if (m.notice !== true) continue;
    const cursor: unknown = m.loadOlderBefore;
    if (typeof cursor === "string") return cursor;
  }
  return null;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The messages and steps a page may read of a
 * stretch of its conversation, with the cursor to the history before it; the
 * rules are those of `pageEvents`, which reads the whole conversation with it.
 * Each field is read once and checked before it is copied, so what is
 * checked is what the page gets.
 */
export function pageHistory(messages: readonly Message[]): PageHistory {
  const shown: PageMessage[] = [];
  const steps: PageStep[] = [];
  for (const m of messages) {
    if (!inConversation(m)) continue;
    const id: unknown = m.id;
    const at: unknown = m.at;
    const parts = m.parts;
    if (typeof id !== "string") continue;
    const time = typeof at === "string" ? at : null;
    match(m.role)
      .with("user", () => {
        const text = typedText(joined(partTexts(parts)));
        if (text !== "")
          shown.push({ id, role: "user", text, streaming: false, at: time });
      })
      .with("assistant", () => {
        const text = joined(partTexts(withoutAgentMarkup(textParts(parts))));
        const own = parts.flatMap((p) => stepOf(p, id));
        if (text === "" && own.length === 0) return;
        shown.push({
          id,
          role: "agent",
          text,
          streaming: m.streaming === true,
          at: time,
        });
        steps.push(...own);
      })
      .exhaustive(() => {});
  }
  return { messages: shown, steps, older: olderOf(messages) };
}

function queueOf(
  queue: readonly QueuedPrompt[],
  messages: readonly Message[],
): PageQueueItem[] {
  const entered = new Set(messages.filter(inConversation).map((m) => m.id));
  return queue.flatMap((item) => {
    const promptId: unknown = item.promptId;
    if (typeof promptId !== "string") return [];
    if (item.starting === true && entered.has(promptId)) return [];
    const texts: string[] = [];
    for (const block of item.blocks) {
      if (block.type !== "text") continue;
      const text: unknown = block.text;
      if (typeof text === "string") texts.push(text);
    }
    return [{ promptId, text: typedText(joined(texts)) }];
  });
}

function stateOf(facts: FollowedFacts): PageState {
  if (facts.status === "failed") return "failed";
  if (facts.waitingApproval) return "waiting-approval";
  if (facts.turnRunning || hasWorkingReply(facts.messages)) return "working";
  if (facts.turnFailed) return "failed";
  const last = facts.messages.filter(inConversation).pop();
  if (last?.error !== undefined) return "failed";
  if (last?.role === "assistant" && last.stopped === true) return "stopped";
  return "idle";
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: What a page may read of the Session it follows.
 * Page code is untrusted, so this is an allow-list that builds every value it
 * returns field by field: the owner's messages as typed, without a framing
 * block of the platform or the harness, and withheld whole when a framing
 * tag is left that no whole block explains; the text of the agent's replies,
 * without the thinking it wrote into them; and of each step only its id,
 * title, kind and status. A thought, a step's input or result, a verdict, an
 * image, a file, an error's detail, a platform notice and every field or kind
 * of part not named here never reach the page. The state says why nothing
 * moves: the follower failed, an approval waits, a turn runs, or how the last
 * turn ended.
 */
export function pageEvents(facts: FollowedFacts): PageView {
  return {
    ...pageHistory(facts.messages),
    queue: queueOf(facts.queue, facts.messages),
    state: stateOf(facts),
  };
}

function sameMessage(a: PageMessage, b: PageMessage): boolean {
  return (
    a.role === b.role &&
    a.text === b.text &&
    a.streaming === b.streaming &&
    a.at === b.at
  );
}

function sameStep(a: PageStep, b: PageStep): boolean {
  return (
    a.messageId === b.messageId &&
    a.title === b.title &&
    a.kind === b.kind &&
    a.status === b.status
  );
}

function sameQueue(
  a: readonly PageQueueItem[],
  b: readonly PageQueueItem[],
): boolean {
  return (
    a.length === b.length &&
    a.every(
      (item, i) => item.promptId === b[i]?.promptId && item.text === b[i]?.text,
    )
  );
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The events that bring a page from what it was
 * told to what it may read now: a message or a step that is new or changed,
 * under the same id, so a reply that grows replaces itself; the queue and the
 * state when they change. Messages that arrive above the first one the page
 * already has are older history, which the page asks for itself, so no event
 * carries them.
 */
export function diffPageEvents(
  previous: PageView,
  next: PageView,
): PageEvent[] {
  const told = new Map(previous.messages.map((m) => [m.id, m]));
  const firstTold = next.messages.findIndex((m) => told.has(m.id));
  const older = new Set(
    next.messages
      .slice(0, Math.max(firstTold, 0))
      .filter((m) => !told.has(m.id))
      .map((m) => m.id),
  );
  const toldSteps = new Map(previous.steps.map((s) => [s.id, s]));
  const events: PageEvent[] = [];
  for (const message of next.messages) {
    if (older.has(message.id)) continue;
    const before = told.get(message.id);
    if (!before || !sameMessage(before, message))
      events.push({ kind: "message", message });
  }
  for (const step of next.steps) {
    if (older.has(step.messageId)) continue;
    const before = toldSteps.get(step.id);
    if (!before || !sameStep(before, step)) events.push({ kind: "step", step });
  }
  if (!sameQueue(previous.queue, next.queue))
    events.push({ kind: "queue", queue: next.queue });
  if (previous.state !== next.state)
    events.push({ kind: "state", state: next.state });
  return events;
}
