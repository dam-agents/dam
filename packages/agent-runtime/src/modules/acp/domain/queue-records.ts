import type { Sender } from "agent-runtime-api";

export interface WaitingPrompt {
  promptId: string;
  prompt: unknown[];
  at: string;
  editable: boolean;
  steerable: boolean;
  unattended: boolean;
  sender?: Sender;
  channelRules?: string;
  sentAt?: string;
}

interface QueueRecordParams {
  promptId?: unknown;
  state?: unknown;
  at?: unknown;
  prompt?: unknown;
  editable?: unknown;
  steerable?: unknown;
  unattended?: unknown;
  sender?: unknown;
  channelRules?: unknown;
  sentAt?: unknown;
}

function parsed(line: string): {
  method?: unknown;
  params?: { update?: Record<string, unknown> } & QueueRecordParams;
} | null {
  try {
    const frame = JSON.parse(line) as unknown;
    return typeof frame === "object" && frame !== null
      ? (frame as ReturnType<typeof parsed>)
      : null;
  } catch {
    return null;
  }
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: rebuilds a Session's waiting prompts from its
 * log. A prompt is waiting from its queued record until its user message
 * enters the conversation (the turn it started, or the turn it was steered
 * into, writes that message with the prompt's id) or a removed or undelivered
 * record ends the wait; an edited record replaces its text. What is left
 * runs again after a restart, in the order it was sent, and a prompt that
 * had started never runs twice.
 */
export function waitingFromLog(lines: readonly string[]): WaitingPrompt[] {
  const waiting = new Map<string, WaitingPrompt>();
  const done = new Set<string>();
  for (const line of lines) {
    if (line.includes('"user_message_chunk"')) {
      const messageId = parsed(line)?.params?.update?.messageId;
      if (typeof messageId === "string") {
        waiting.delete(messageId);
        done.add(messageId);
      }
      continue;
    }
    if (!line.includes('"platform/queueRecord"')) continue;
    const frame = parsed(line);
    if (frame?.method !== "platform/queueRecord") continue;
    const params = frame.params ?? {};
    const { promptId, state } = params;
    if (typeof promptId !== "string" || done.has(promptId)) continue;
    if (state === "removed" || state === "undelivered") {
      waiting.delete(promptId);
      done.add(promptId);
      continue;
    }
    const prompt = Array.isArray(params.prompt) ? params.prompt : null;
    if (state === "edited") {
      const entry = waiting.get(promptId);
      if (entry && prompt) entry.prompt = prompt;
      continue;
    }
    if (state !== "queued" || prompt === null) continue;
    waiting.set(promptId, {
      promptId,
      prompt,
      at: typeof params.at === "string" ? params.at : new Date().toISOString(),
      editable: params.editable === true,
      steerable: params.steerable === true,
      unattended: params.unattended === true,
      ...(typeof params.sender === "object" &&
        params.sender !== null && { sender: params.sender as Sender }),
      ...(typeof params.channelRules === "string" &&
        params.channelRules !== "" && { channelRules: params.channelRules }),
      ...(typeof params.sentAt === "string" && { sentAt: params.sentAt }),
    });
  }
  const sentAt = (prompt: WaitingPrompt) => prompt.sentAt ?? prompt.at;
  return [...waiting.values()].sort((a, b) =>
    sentAt(a) < sentAt(b) ? -1 : sentAt(a) > sentAt(b) ? 1 : 0,
  );
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: what a Session's log says of one prompt id: still
 * waiting (queued or edited), started (its user message entered the
 * conversation), or gone (removed, refused or undelivered). A prompt sent
 * again under an id that is waiting or started is a duplicate; one sent again
 * after it was gone is new.
 */
export function promptStateIn(
  lines: readonly string[],
  promptId: string,
): "waiting" | "started" | "gone" | null {
  const quoted = `"${promptId}"`;
  let state: "waiting" | "started" | "gone" | null = null;
  for (const line of lines) {
    if (!line.includes(quoted)) continue;
    if (line.includes('"user_message_chunk"')) {
      if (parsed(line)?.params?.update?.messageId === promptId)
        state = "started";
      continue;
    }
    const frame = parsed(line);
    if (frame?.method !== "platform/queueRecord") continue;
    if (frame.params?.promptId !== promptId || state === "started") continue;
    const recorded = frame.params.state;
    state =
      recorded === "removed" || recorded === "undelivered" ? "gone" : "waiting";
  }
  return state;
}
