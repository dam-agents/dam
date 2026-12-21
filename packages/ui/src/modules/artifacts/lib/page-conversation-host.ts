import {
  ARTIFACT_CONVERSATION_EVENT_TYPE,
  ARTIFACT_REQUEST_MAX_IN_FLIGHT,
  type ArtifactConversationEventMessage,
  type ArtifactConversationMessage,
  type ArtifactConversationResult,
  type ArtifactListConversationsResult,
  type ArtifactOpenConversationResult,
  type PageConversationEvent,
  type PageConversationName,
  type PageConversationRefusal,
  type PageConversationView,
} from "api-server-api";
import { match } from "ts-pattern";

import { extractErrorMessage, isSpendRefusal } from "../../acp/errors.js";
import type {
  FollowerSnapshot,
  FollowTarget,
  SessionFollower,
} from "../../sessions/lib/session-follower.js";
import { diffPageEvents, pageEvents, pageHistory } from "./page-events.js";
import type { PageFollowers } from "./page-followers.js";

type Refusal = { ok: false; reason: PageConversationRefusal };

export type ConversationOpened =
  Extract<ArtifactOpenConversationResult, { ok: true }> | Refusal;

export type ConversationListed =
  Extract<ArtifactListConversationsResult, { ok: true }> | Refusal;

/**
 * UNIT_BOUNDARY_DESCRIPTION: what the host asks to open or list a page's
 * conversations. The server answers with its own refusals; the app's rules in
 * front of it add the ones only the app knows, such as `feature-off` and
 * `not-sealed`, so an answer here carries any refusal a page may be told.
 */
export interface ConversationServer {
  open: (name: PageConversationName) => Promise<ConversationOpened>;
  list: () => Promise<ConversationListed>;
}

export interface WaitingApproval {
  agentId: string;
  sessionId: string;
}

export interface PageConversationHost {
  serve: (
    call: ArtifactConversationMessage,
  ) => Promise<ArtifactConversationResult>;
  closeAll: () => void;
}

type Followed =
  | { ok: true; follower: SessionFollower }
  | { ok: false; reason: PageConversationRefusal };

interface Told {
  agentId: string | null;
  view: PageConversationView | null;
  cursors: Set<string>;
  paging: Map<string, Promise<ArtifactConversationResult>>;
  waiting: WaitingApproval | null;
}

interface Held {
  told: Told;
  followed: Promise<Followed>;
}

const DONE: ArtifactConversationResult = { ok: true };

const refused = (
  reason: PageConversationRefusal,
): ArtifactConversationResult => ({ ok: false, reason });

function sendRefusal(err: unknown): PageConversationRefusal {
  return isSpendRefusal(extractErrorMessage(err))
    ? "spend-limit"
    : "agent-unreachable";
}

function targetOf(
  opened: Extract<ConversationOpened, { ok: true }>,
): FollowTarget {
  const { agentId } = opened;
  return opened.sessionId === null
    ? { agentId, sessionId: null, start: { platform: opened.start.platform } }
    : { agentId, sessionId: opened.sessionId };
}

function eventMessage(
  conversation: PageConversationName,
  event: PageConversationEvent,
): ArtifactConversationEventMessage {
  const type = ARTIFACT_CONVERSATION_EVENT_TYPE;
  return match(event)
    .with(
      { kind: "message" },
      ({ kind, message }): ArtifactConversationEventMessage => ({
        type,
        conversation,
        kind,
        message,
      }),
    )
    .with(
      { kind: "step" },
      ({ kind, step }): ArtifactConversationEventMessage => ({
        type,
        conversation,
        kind,
        step,
      }),
    )
    .with(
      { kind: "queue" },
      ({ kind, queue }): ArtifactConversationEventMessage => ({
        type,
        conversation,
        kind,
        queue,
      }),
    )
    .with(
      { kind: "state" },
      ({ kind, state }): ArtifactConversationEventMessage => ({
        type,
        conversation,
        kind,
        state,
      }),
    )
    .exhaustive();
}

function waitingOf(
  agentId: string,
  snapshot: FollowerSnapshot,
): WaitingApproval | null {
  return snapshot.waitingApproval && snapshot.sessionId !== null
    ? { agentId, sessionId: snapshot.sessionId }
    : null;
}

function sameWaiting(
  a: WaitingApproval | null,
  b: WaitingApproval | null,
): boolean {
  return a?.agentId === b?.agentId && a?.sessionId === b?.sessionId;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The app's side of the conversations of one
 * document shown in a page frame. Page code is untrusted, so a page names a
 * conversation only by a name: the server answers which Session that name is
 * for this page and its owner, and the follower follows only that Session,
 * started, when there is none yet, from the metadata the server chose.
 * Nothing a page posts names a Session or reaches that metadata. A page reads
 * only what `pageEvents` lets through: the conversation as it is when `open`
 * answers, then each change as an event, and a page of history only before a
 * cursor the app gave it, loaded once however often it is asked for. At most
 * as many conversations take a place as a page may have requests in flight:
 * those open or opening, those the page closed while the server still looks
 * them up, and those it closed while a reply waits for an approval; so a page
 * that opens and closes names in a loop cannot make the server look up
 * Sessions without end. Closing a conversation, or the document, stops
 * following it and never stops its reply; a conversation the page closes
 * while its reply waits for the owner's approval is still watched, without a
 * word to the page, until the wait ends, so page code can neither show nor
 * hide the notice outside the page that `onWaiting` feeds.
 */
export function createPageConversationHost(deps: {
  server: ConversationServer;
  followers: PageFollowers;
  push: (event: ArtifactConversationEventMessage) => void;
  onWaiting: (waiting: readonly WaitingApproval[]) => void;
}): PageConversationHost {
  const held = new Map<PageConversationName, Held>();
  const settling = new Set<Held>();
  const lingering = new Map<Told, SessionFollower>();
  let closed = false;
  let listing: Promise<ArtifactConversationResult> | null = null;

  const places = () => held.size + settling.size + lingering.size;

  const reportWaiting = () =>
    deps.onWaiting(
      [
        ...[...held.values()].map(({ told }) => told),
        ...lingering.keys(),
      ].flatMap((told) => (told.waiting ? [told.waiting] : [])),
    );

  const release = (told: Told) => {
    const follower = lingering.get(told);
    if (!follower) return;
    lingering.delete(told);
    queueMicrotask(() => follower.close());
  };

  const changed = (
    name: PageConversationName,
    told: Told,
    agentId: string,
    snapshot: FollowerSnapshot,
  ) => {
    if (closed) return;
    const shown = held.get(name)?.told === told;
    if (!shown && !lingering.has(told)) return;
    const waiting = waitingOf(agentId, snapshot);
    if (!sameWaiting(told.waiting, waiting)) {
      told.waiting = waiting;
      reportWaiting();
    }
    if (!shown) {
      if (waiting === null) release(told);
      return;
    }
    if (told.view === null) return;
    const next = pageEvents(snapshot);
    for (const event of diffPageEvents(told.view, next))
      deps.push(eventMessage(name, event));
    told.view = next;
  };

  const follow = async (
    name: PageConversationName,
    told: Told,
  ): Promise<Followed> => {
    const opened = await deps.server
      .open(name)
      .catch((): ConversationOpened => ({
        ok: false,
        reason: "agent-unreachable",
      }));
    if (!opened.ok) return opened;
    if (closed || held.get(name)?.told !== told)
      return { ok: false, reason: "invalid-request" };
    told.agentId = opened.agentId;
    const made = deps.followers.follow(targetOf(opened), (snapshot) =>
      changed(name, told, opened.agentId, snapshot),
    );
    if (!made.ok) return made;
    try {
      await made.follower.ready;
    } catch {
      made.follower.close();
      return { ok: false, reason: "agent-unreachable" };
    }
    return made;
  };

  const heldFor = (name: PageConversationName): Held | null => {
    const known = held.get(name);
    if (known) return known;
    if (closed || places() >= ARTIFACT_REQUEST_MAX_IN_FLIGHT) return null;
    const told: Told = {
      agentId: null,
      view: null,
      cursors: new Set(),
      paging: new Map(),
      waiting: null,
    };
    const followed = follow(name, told)
      .catch((): Followed => ({ ok: false, reason: "agent-unreachable" }))
      .then((outcome) => {
        if (!outcome.ok && held.get(name)?.told === told) held.delete(name);
        return outcome;
      });
    const made: Held = { told, followed };
    held.set(name, made);
    return made;
  };

  const withFollower = async (
    name: PageConversationName,
    run: (
      follower: SessionFollower,
      told: Told,
    ) => Promise<ArtifactConversationResult>,
  ): Promise<ArtifactConversationResult> => {
    const conversation = heldFor(name);
    if (!conversation) return refused("too-many-open");
    const followed = await conversation.followed;
    if (!followed.ok) return refused(followed.reason);
    return run(followed.follower, conversation.told);
  };

  const noteCursor = (told: Told, older: string | null) => {
    if (older !== null) told.cursors.add(older);
  };

  const close = async (
    name: PageConversationName,
  ): Promise<ArtifactConversationResult> => {
    const conversation = held.get(name);
    if (!conversation) return DONE;
    held.delete(name);
    settling.add(conversation);
    const followed = await conversation.followed;
    settling.delete(conversation);
    if (!followed.ok) return DONE;
    const { told } = conversation;
    const waiting =
      told.agentId === null
        ? null
        : waitingOf(told.agentId, followed.follower.snapshot());
    told.waiting = waiting;
    if (waiting !== null && !closed) lingering.set(told, followed.follower);
    else followed.follower.close();
    reportWaiting();
    return DONE;
  };

  const forget = (name: PageConversationName) => {
    const conversation = held.get(name);
    if (!conversation) return;
    held.delete(name);
    void conversation.followed.then((followed) => {
      if (followed.ok) followed.follower.close();
    });
    reportWaiting();
  };

  const history = (
    follower: SessionFollower,
    told: Told,
    before: string,
  ): Promise<ArtifactConversationResult> => {
    const asked = told.paging.get(before);
    if (asked) return asked;
    if (!told.cursors.has(before))
      return Promise.resolve(refused("invalid-request"));
    const paged = follower
      .loadOlder(before)
      .then(
        (messages): ArtifactConversationResult => {
          told.cursors.delete(before);
          const page = pageHistory(messages);
          noteCursor(told, page.older);
          return {
            ok: true,
            messages: page.messages,
            steps: page.steps,
            older: page.older,
          };
        },
        () => refused("agent-unreachable"),
      )
      .finally(() => told.paging.delete(before));
    told.paging.set(before, paged);
    return paged;
  };
  const list = (): Promise<ArtifactConversationResult> => {
    if (listing) return listing;
    const asked = deps.server
      .list()
      .then(
        (listed): ArtifactConversationResult =>
          listed.ok
            ? {
                ok: true,
                conversations: listed.conversations.map((c) => ({
                  name: c.name,
                  updatedAt: c.updatedAt,
                  title: c.title,
                })),
              }
            : refused(listed.reason),
        () => refused("agent-unreachable"),
      )
      .finally(() => {
        if (listing === asked) listing = null;
      });
    listing = asked;
    return asked;
  };

  const served = (
    call: ArtifactConversationMessage,
  ): Promise<ArtifactConversationResult> =>
    match(call)
      .with({ op: "open" }, ({ conversation }) =>
        withFollower(conversation, (follower, told) => {
          const view = pageEvents(follower.snapshot());
          told.view = view;
          noteCursor(told, view.older);
          return Promise.resolve({
            ok: true,
            messages: view.messages,
            steps: view.steps,
            queue: view.queue,
            state: view.state,
            older: view.older,
          });
        }),
      )
      .with({ op: "send" }, ({ conversation, text }) =>
        withFollower(conversation, (follower) =>
          follower.send(text).then(
            ({ promptId, queued }): ArtifactConversationResult => ({
              ok: true,
              promptId,
              queued,
            }),
            (err: unknown) => refused(sendRefusal(err)),
          ),
        ),
      )
      .with({ op: "history" }, ({ conversation, before }) =>
        withFollower(conversation, (follower, told) =>
          history(follower, told, before),
        ),
      )
      .with({ op: "stop" }, ({ conversation }) =>
        withFollower(conversation, (follower) =>
          follower.stop().then(
            () => DONE,
            () => refused("agent-unreachable"),
          ),
        ),
      )
      .with({ op: "close" }, ({ conversation }) => close(conversation))
      .with({ op: "list" }, list)
      .exhaustive();

  const serve = (
    call: ArtifactConversationMessage,
  ): Promise<ArtifactConversationResult> =>
    Promise.resolve()
      .then(() => served(call))
      .catch(() => {
        if (call.op !== "list") forget(call.conversation);
        return refused("agent-unreachable");
      });

  return {
    serve,
    closeAll: () => {
      if (closed) return;
      closed = true;
      const all = [...held.values()];
      held.clear();
      for (const conversation of all)
        void conversation.followed.then((followed) => {
          if (followed.ok) followed.follower.close();
        });
      for (const follower of lingering.values()) follower.close();
      lingering.clear();
      deps.followers.closeAll();
      deps.onWaiting([]);
    },
  };
}
