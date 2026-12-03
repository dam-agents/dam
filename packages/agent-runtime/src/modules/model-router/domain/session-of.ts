import type { IncomingMessage } from "node:http";
import type { ModelRouterBinding } from "../../runtime-channel/manifest.js";

export const SESSION_HEADER = "x-platform-session";
export const REQUEST_CLASS_HEADER = "x-claude-code-request-class";
const CLAUDE_SESSION_HEADER = "x-claude-code-session-id";
const CLAUDE_AGENT_HEADER = "x-claude-code-agent-id";

export interface SessionHandle {
  sessionId: string;
  parentSessionId?: string;
  forkedFrom?: string;
}

const CLAUDE_SESSION_IN_USER_ID = /_session_([0-9a-f-]{36})$/i;

/**
 * UNIT_BOUNDARY_DESCRIPTION: Claude Code 2.1 stamps `metadata.user_id` with
 * a JSON object (`session_id`, `parent_session_id` on a forked conversation,
 * which a fork subagent is and a rewound Session's copy is too, device and
 * account ids); older releases stamped
 * `user_<hash>_account_<uuid>_session_<uuid>`. Both name the session.
 */
const claudeUserId = (
  userId: string,
): { session_id?: string; parent_session_id?: string } | null => {
  if (!userId.startsWith("{")) return null;
  try {
    const parsed: unknown = JSON.parse(userId);
    if (!parsed || typeof parsed !== "object") return null;
    const { session_id, parent_session_id } = parsed as Record<string, unknown>;
    return {
      ...(typeof session_id === "string" && { session_id }),
      ...(typeof parent_session_id === "string" && { parent_session_id }),
    };
  } catch {
    return null;
  }
};

const header = (req: IncomingMessage, name: string): string | null => {
  const value = req.headers[name];
  const first = Array.isArray(value) ? value[0] : value;
  return first?.trim() || null;
};

export const requestClassOf = (req: IncomingMessage): string | null =>
  header(req, REQUEST_CLASS_HEADER);

const SIDE_CLASSES = new Set([
  "auxiliary",
  "subagent",
  "workflow",
  "side_reply",
]);

/**
 * UNIT_BOUNDARY_DESCRIPTION: whether Claude Code marked a call as auxiliary
 * and stamped no subagent id, the class its auto-mode classifier arrives in
 * and which its titles, WebFetch summaries and side replies share. A
 * subagent's and a workflow agent's work is never this class, so the router
 * keeps such a call on the side-call rules even when it names the same model
 * the classifier does.
 */
export function isAuxiliaryCall(req: IncomingMessage): boolean {
  return (
    header(req, REQUEST_CLASS_HEADER) === "auxiliary" &&
    header(req, CLAUDE_AGENT_HEADER) === null
  );
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: whether Claude Code marked a call as one beside
 * the conversation: an auxiliary call (a session title, a WebFetch summary,
 * the auto-mode classifier), a subagent's, a workflow agent's or a side
 * reply, in the class it sends once the image turns its gateway hint
 * headers on, or any call stamped with a subagent's id, which covers a
 * subagent's compaction. A main-conversation turn, its compaction and a
 * call without the class are not side calls.
 */
export function isSideCall(req: IncomingMessage): boolean {
  const cls = header(req, REQUEST_CLASS_HEADER);
  return (
    (cls !== null && SIDE_CLASSES.has(cls)) ||
    header(req, CLAUDE_AGENT_HEADER) !== null
  );
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: which Session a model call belongs to, read from
 * what each harness stamps on its calls: Bob's `X-Task-Id` with
 * `X-Parent-Task-Id` on a subagent's calls, Codex's `session-id` header with
 * a subagent's own `thread-id`, Claude Code's request metadata `user_id`
 * (its `session_id`, or the `_session_<uuid>` an older release ends it
 * with) or its `x-claude-code-session-id` header, with
 * `x-claude-code-agent-id` on a subagent's call, which belongs to the
 * conversation it runs in, and carries as `forkedFrom` the conversation
 * that one was forked from, for the caller to pick between (a rewound
 * Session's copy is a Session, a fork subagent's conversation is none); the
 * parent alone marks no subagent. Pi's `x-platform-session` from its
 * extension. The root ids equal the ACP session id, except in a Codex or
 * Bob terminal, whose own id the caller maps back.
 */
export function sessionOf(
  req: IncomingMessage,
  body: Record<string, unknown>,
): SessionHandle | null {
  const marked = harnessSessionOf(req, body);
  if (marked) return marked;
  const stamped = sessionStampOf(req);
  return stamped ? { sessionId: stamped } : null;
}

export function sessionStampOf(req: IncomingMessage): string | null {
  return header(req, SESSION_HEADER);
}

function harnessSessionOf(
  req: IncomingMessage,
  body: Record<string, unknown>,
): SessionHandle | null {
  const task = header(req, "x-task-id");
  if (task) {
    const parent = header(req, "x-parent-task-id");
    return parent
      ? { sessionId: task, parentSessionId: parent }
      : { sessionId: task };
  }
  const codex = header(req, "session-id") ?? header(req, "session_id");
  if (codex) {
    const thread = header(req, "thread-id");
    return thread && thread !== codex
      ? { sessionId: thread, parentSessionId: codex }
      : { sessionId: codex };
  }
  const metadata = body.metadata;
  const userId =
    metadata && typeof metadata === "object"
      ? (metadata as Record<string, unknown>).user_id
      : undefined;
  const stamped = typeof userId === "string" ? claudeUserId(userId) : null;
  const own =
    stamped?.session_id ??
    (typeof userId === "string"
      ? CLAUDE_SESSION_IN_USER_ID.exec(userId)?.[1]
      : undefined) ??
    header(req, CLAUDE_SESSION_HEADER);
  if (!own) return null;
  const agent = header(req, CLAUDE_AGENT_HEADER);
  if (!agent) return { sessionId: own };
  const forkedFrom = stamped?.parent_session_id;
  return {
    sessionId: agent,
    parentSessionId: own,
    ...(forkedFrom && forkedFrom !== own && { forkedFrom }),
  };
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the Session a subagent's call belongs to, among
 * the conversation it runs in and the one that conversation was forked from.
 * Both stamp the same shape: a rewound Session's copy is a Session of its
 * own whose parent is the deleted original, and Claude Code's fork subagent
 * runs in a private conversation of its own whose parent is the Session.
 * The conversation that is a Session wins; one that is none books to what
 * it was forked from, when that is a Session.
 */
export function subagentSessionOf(
  handle: SessionHandle,
  isSession: (id: string) => boolean,
): string | undefined {
  const { parentSessionId, forkedFrom } = handle;
  if (parentSessionId === undefined) return undefined;
  if (forkedFrom === undefined || isSession(parentSessionId))
    return parentSessionId;
  return isSession(forkedFrom) ? forkedFrom : parentSessionId;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: a harness whose calls carry no session marker
 * (Copilot) serves every session from one process; while exactly one of its
 * sessions runs a turn, an unmarked call is that turn's, so its spend is the
 * session's. With several turns at once the call names none.
 */
export function sessionOfRunningTurn(
  binding: ModelRouterBinding | undefined,
  running: readonly string[],
): SessionHandle | null {
  return binding?.sessionFromRunningTurn && running.length === 1
    ? { sessionId: running[0]! }
    : null;
}

export interface RunningTurn {
  sessionId: string;
  startedAt: number;
  lastMarkedAt: number | null;
  openedAt: number | null;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the Session an unmarked opening call belongs to,
 * on a harness whose first call of a new task carries no Session marker
 * (Bob). Only a turn that has sent no marked call and been given no opening
 * call since it started can be waiting for its first call, and turns that
 * never sent a marked call (a new Session) come first. Among those the turn whose prompt went out first
 * wins, since a harness answers its prompts in the order they arrive.
 */
export function openingCallSessionOf(
  turns: readonly RunningTurn[],
): string | null {
  const waiting = turns.filter(
    (t) =>
      (t.lastMarkedAt === null || t.lastMarkedAt < t.startedAt) &&
      (t.openedAt === null || t.openedAt < t.startedAt),
  );
  waiting.sort(
    (a, b) =>
      Number(a.lastMarkedAt !== null) - Number(b.lastMarkedAt !== null) ||
      a.startedAt - b.startedAt,
  );
  return waiting[0]?.sessionId ?? null;
}
