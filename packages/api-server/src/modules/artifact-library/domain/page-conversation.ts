import {
  conversationNameOf,
  pageConversationKey,
  parsePageConversationKey,
  SessionType,
  type PageConversationEntry,
  type PageConversationName,
  type PageConversationStart,
  type SessionPair,
} from "api-server-api";
import { match } from "ts-pattern";

import type { PageAgentState } from "./page-data.js";
import { shortenedSessionTitle } from "./viewer-bridge.js";

export type PageConversationRefusal =
  "past-version" | "agent-gone" | "invalid-request";

export type PageConversationAccess =
  | { allowed: true; agentId: string }
  | { allowed: false; reason: PageConversationRefusal };

/**
 * UNIT_BOUNDARY_DESCRIPTION: a Page Conversation's title names the page,
 * then says it is the page's chat and which one, so the session list never
 * shows it with the same title as the Session a page's prompt with the same
 * conversation name opens.
 */
export function pageConversationTitle(
  artifactTitle: string,
  name: PageConversationName,
): string {
  return shortenedSessionTitle(artifactTitle, ` · chat · ${name}`);
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: whether a page's conversation may open, decided
 * by owner scoping alone. Only the owner of an interactive HTML page that an
 * Agent published may open one, on the latest version, while the Agent is
 * live. A caller who is not the owner gets the refusal of a page that cannot
 * chat, so they learn nothing about the page. It reads no feature flag: a flag
 * never gates an endpoint, so the app, not the server, refuses a page whose
 * owner has the feature off or that was not shown sealed.
 */
export function pageConversationAccess(input: {
  kind: string;
  interactive: boolean;
  agentId: string | null;
  latestVersion: boolean;
  callerIsOwner: boolean;
  pageAgent: PageAgentState;
}): PageConversationAccess {
  const { agentId } = input;
  if (
    input.kind !== "html" ||
    !input.interactive ||
    agentId === null ||
    !input.callerIsOwner
  )
    return { allowed: false, reason: "invalid-request" };
  if (!input.latestVersion) return { allowed: false, reason: "past-version" };
  return match(input.pageAgent)
    .with("live", (): PageConversationAccess => ({ allowed: true, agentId }))
    .with("disabled", "deleted", (): PageConversationAccess => ({
      allowed: false,
      reason: "agent-gone",
    }))
    .exhaustive();
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: whether a person may start a Session of type
 * `page_conversation` with this key. The key is what the client sent at
 * `session/new`, and any client with a chat socket can send it, an Agent
 * Editor too. So only the Agent's owner may start one, and only with a key
 * that names them. Else an editor could plant a Session under the owner's key
 * with its own tool approval setting, and the owner would chat in it from the
 * page.
 */
export function mayStartPageConversation(
  key: unknown,
  starterSub: string,
  agentOwner: string,
): boolean {
  if (starterSub !== agentOwner || typeof key !== "string") return false;
  return parsePageConversationKey(key)?.ownerSub === starterSub;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: one Session as the Agent's session list names it,
 * with the fields a Page Conversation is found by. `key` is the Session's
 * `threadTs`, which the client that made the Session wrote. `startedBy` is
 * the sub of the person who sent its first prompt, as the platform stamped
 * it, and `updatedAt` is null until the Session has had a prompt. `title` is
 * the start of the first message typed into it, as the runtime saved it, and
 * never a title the harness gave, which can sum up tool output. It is null
 * before the first message and from a runtime too old to give it.
 */
export interface ListedSession {
  sessionId: string;
  type: string | null;
  key: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  startedBy: string | null;
  title: string | null;
}

function instant(at: string | null): number {
  const parsed = at === null ? Number.NaN : Date.parse(at);
  return Number.isNaN(parsed) ? Number.POSITIVE_INFINITY : parsed;
}

function olderThan(a: ListedSession, b: ListedSession): boolean {
  const [atA, atB] = [instant(a.createdAt), instant(b.createdAt)];
  return atA < atB || (atA === atB && a.sessionId < b.sessionId);
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the Session that is a page's conversation: a
 * Session of the Page Conversation type whose key is exactly this key, so no
 * Session of a page's prompt and no Session of another page, name or person
 * is ever returned. The key is only what a client asked for, and any client
 * that may make Sessions on the Agent, an editor of a Shared Agent too, can
 * spell it; so the Session must also have been started by the page's owner.
 * That keeps out a Session that another person started through the chat
 * relay. Later writes are the runtime's to refuse: it takes a prompt, a
 * steer, a queue edit or a settings change into a Page Conversation only
 * from the owner that its key names. The runtime keeps a Session's type and key as it was created. A Session that never had a prompt is skipped: some harnesses keep no
 * transcript for it, so it cannot be loaded later. When two Sessions match, as when two tabs send a
 * first message at the same moment, the older one is the conversation, so
 * every open answers the same one.
 */
export function findPageConversation(
  sessions: readonly ListedSession[],
  key: string,
  ownerSub: string,
): ListedSession | null {
  return sessions
    .filter(
      (s) =>
        s.type === SessionType.PageConversation &&
        s.key === key &&
        s.startedBy === ownerSub &&
        s.updatedAt !== null,
    )
    .reduce<ListedSession | null>(
      (oldest, s) => (oldest === null || olderThan(s, oldest) ? s : oldest),
      null,
    );
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: a page's conversations for its owner, newest
 * first, one entry per name. Each entry is the Session that
 * `findPageConversation` finds for its name, so the list and an open never
 * name two Sessions for one conversation, and a conversation with no message
 * yet is not listed. Each entry has the title of its Session's first
 * message, so a page can show a list a person reads.
 */
export function pageConversationsOf(
  sessions: readonly ListedSession[],
  artifactId: string,
  ownerSub: string,
): PageConversationEntry[] {
  const names = new Set(
    sessions.flatMap((s) => {
      if (s.type !== SessionType.PageConversation || s.key === null) return [];
      const name = conversationNameOf(s.key, artifactId, ownerSub);
      return name === null ? [] : [name];
    }),
  );
  return [...names]
    .flatMap((name): PageConversationEntry[] => {
      const found = findPageConversation(
        sessions,
        pageConversationKey(artifactId, name, ownerSub),
        ownerSub,
      );
      return found?.updatedAt
        ? [
            {
              name,
              sessionId: found.sessionId,
              updatedAt: found.updatedAt,
              title: found.title,
            },
          ]
        : [];
    })
    .sort(
      (a, b) =>
        instant(b.updatedAt) - instant(a.updatedAt) ||
        (a.name < b.name ? -1 : 1),
    );
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the `_meta.platform` of the `session/new` that
 * starts a Page Conversation with its first message. It always names the
 * model: the chat relay gives a frame that names none the agent's chat
 * default, and a page runs on its own pick or on the channel pair. A Session
 * on the channel pair is marked as following it, so it takes a later change
 * of that pair. Null when no model can be named: no provider can run the
 * agent's harness, or the pair has no model. A runtime that routes no
 * Session Pairs gets no pair, since the relay fills none in for it either.
 */
export function pageConversationStart(input: {
  key: string;
  title: string;
  pair: SessionPair | null | undefined;
  followsChannel: boolean;
}): PageConversationStart | null {
  const platform = {
    type: SessionType.PageConversation,
    threadTs: input.key,
    customTitle: input.title,
  };
  const { pair } = input;
  if (pair === undefined) return { platform };
  if (pair === null || pair.model === null) return null;
  return {
    platform: {
      ...platform,
      ...(input.followsChannel && { follows: "channel" as const }),
      harness: pair.harness,
      ...(pair.provider !== null && { provider: pair.provider }),
      model: pair.model,
      ...(pair.settings && { settings: pair.settings }),
    },
  };
}
