import { createHash } from "node:crypto";
import type { FeatureMode } from "api-server-api";
import { getLogger } from "../../../core/logger.js";
import { slackErrorCode } from "./slack-error-code.js";
import { formatError } from "../../../core/format-error.js";
import {
  DISMISS_DAYS,
  cardMetadata,
  closedCard,
  deletedAgentCard,
  heldAtGateway,
  hostRowKey,
  keyButtons,
  lateAllowReply,
  lineOutcomeOf,
  noteBlock,
  ownerCard,
  retiredCard,
  rowOffersRule,
  rowWaits,
  slackRedirect,
  threadHolds,
  threadLine,
  type ButtonTarget,
  type CardRow,
  type OwnerCardKind,
  type OwnerAnswer,
  type OwnerCardThread,
  type OwnerRequestView,
  type ThreadLineState,
} from "../domain/owner-request-cards.js";
import {
  answerFromFields,
  questionCard,
  type OwnerQuestionView,
} from "../domain/owner-question-card.js";
import {
  approvalsList,
  type ApprovalsListEntry,
} from "../domain/owner-approvals-list.js";
import type {
  OwnerCard,
  OwnerCardItem,
  OwnerRequestCardsRepository,
} from "./owner-request-cards-repository.js";
import type {
  SlackGateway,
  SlackPrivateReply,
  SlackWorkspace,
} from "./slack-gateway.js";

export interface OwnerRequestPortsForSlack {
  view(id: string): Promise<Omit<OwnerRequestView, "agentName"> | null>;
  refuseUnreachable(id: string): Promise<boolean>;
  anyoneWaits(id: string): Promise<boolean>;
  waiting(input: {
    since: Date;
    limit: number;
    ownerSubs: readonly string[];
    excluding: readonly string[];
  }): Promise<string[]>;
  waitingFor(ownerSub: string): Promise<string[]>;
  releaseTurnWaits(
    agentId: string,
    release: { turnStartedAt: number; sessionIds: string[] },
  ): Promise<void>;
  decide(input: {
    requestId: string;
    answer: DecidedAnswer;
    ownerSub: string;
    slackUserId: string;
    teamId: string;
  }): Promise<DecideResult>;
  cards: OwnerRequestCardsRepository;
}

// UNIT_BOUNDARY_DESCRIPTION: the experimental feature that gives an owner request cards in Slack: the install's mode for it, whether one owner has it on, and the owner's own switch, which the approvals command writes.
export interface OwnerRequestsOptIn {
  mode: FeatureMode;
  isOn(ownerSub: string): Promise<boolean>;
  set(ownerSub: string, on: boolean): Promise<void>;
}

export const OWNER_REQUESTS_OFF: OwnerRequestsOptIn = {
  mode: "off",
  isOn: async () => false,
  set: async () => {},
};

export type DecidedAnswer = Exclude<OwnerAnswer, "dismiss">;

export type DecideResult = "applied" | "not-actionable" | "conflict";

// UNIT_BOUNDARY_DESCRIPTION: what the question cards read of sub-agent questions, by the asking run's id: the question as it stands, the questions that still wait, those of one owner, and the owner's answer through the delegation control the web uses.
export interface OwnerQuestionPortsForSlack {
  view(runId: string): Promise<{
    runId: string;
    invocationId: string;
    label: string | null;
    driverAgentId: string;
    ownerSub: string;
    question: string;
    options: string[];
    defaultOption: string;
    askedAt: string;
    answerBy: string;
    status: "asking" | "answered" | "stopped";
    answer: { text: string; by: "owner" | "default" } | null;
  } | null>;
  open(limit: number): Promise<string[]>;
  waitingFor(ownerSub: string): Promise<string[]>;
  answer(input: {
    runId: string;
    text: string;
    ownerSub: string;
  }): Promise<"applied" | "not-actionable">;
}

type QuestionData = NonNullable<
  Awaited<ReturnType<OwnerQuestionPortsForSlack["view"]>>
>;

export interface AddressedTurnThread {
  turnKey: string;
  channelId: string;
  threadTs: string;
  teamId: SlackWorkspace;
  startedBy: string | null;
  askers: string[];
}

type Shown = "posted" | "edited" | "failed" | "unreachable";

const REPOST_AFTER_MS = 5 * 60 * 1000;
const BACKGROUND_DELAY_MS = 60 * 1000;

function startOfUtcDay(): Date {
  const now = new Date();
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
}
const UNTRUSTED_CARDS_PAGE = 200;

const LASTING_POST_ERRORS = [
  "missing_scope",
  "not_allowed_token_type",
  "invalid_auth",
  "account_inactive",
  "token_revoked",
  "cannot_dm_bot",
  "user_not_found",
  "channel_not_found",
  "not_in_channel",
];

function buttonKey(ids: readonly string[]): string {
  return createHash("sha256")
    .update([...ids].sort().join("\n"))
    .digest("base64url")
    .slice(0, 16);
}

export interface SlackLink {
  externalUserId: string;
  teamId: string | null;
  source: "oauth" | "email";
}

export type LinkAnswer = "answers" | "off" | "untrusted" | "unknown";

interface OwnerDestination {
  userId: string;
  teamId: string;
  source: "oauth" | "email";
}

function lasting(err: unknown): boolean {
  const text = formatError(err);
  return LASTING_POST_ERRORS.some((code) => text.includes(code));
}

// UNIT_BOUNDARY_DESCRIPTION: places owner requests on cards in the owner's Slack DM and keeps the line in each waiting thread true. It runs on the channels leader, and one lock per owner orders every placement and edit, so two requests that arrive together join one card. A `turn` request joins the agent's turn card in the workspace of the turn and names the thread it came from; a `background` request joins the agent's background card, a network request under the row of its host and a web search under the row of all searches, and gets no row while the owner's dismissal of that agent and host lasts; a raise moves a request from its background or call card in the turn's workspace to the turn card, and a call card it empties closes. A sub-agent's request goes on the cards of the agent it surfaces on, and that agent's addressed turns give its turn card. A card's row is written before its post; a join from a thread the card does not name yet, or a background row that starts to wait, posts the card again when the old post is more than five minutes old, so Slack notifies the owner once more, and any other join edits it. A click answers every request its button names, as the owner; Dismiss also denies the row's waiting requests once and writes the dismissal. A click on a card draws its note into that card, and a click in the approvals list answers with a private note. A turn request with no link of the owner in the turn's workspace, or whose card no workspace can post for a lasting reason, is denied at once, so no thread waits for a card that never comes. The line in each thread says that the agent asked its owner while a request waits and the thread's turn is open and not released, that the agent went on without the step while one is still pending, and how the requests ended once every request settled. A new turn card of a turn whose line an earlier card posted takes that line over.
export function createSlackOwnerRequests(deps: {
  ports: OwnerRequestPortsForSlack;
  gateway: () => Promise<SlackGateway | null>;
  slackLinksOf: (ownerSub: string) => Promise<ReadonlyArray<SlackLink>>;
  /* UNIT_BOUNDARY_DESCRIPTION: what a link of the owner does for approvals in
   * one workspace, decided by the caller that holds the trust list and the
   * owner's feature switch: `answers`, `off` for a person or an install that
   * turns the feature off, or `untrusted` for an email pairing that may not
   * answer there. */
  linkAnswer: (
    ownerSub: string,
    link: SlackLink,
    workspace: string,
  ) => Promise<LinkAnswer>;
  trustedWorkspaces: readonly string[];
  /* UNIT_BOUNDARY_DESCRIPTION: whether this process still serves Slack as the
   * channels leader, read before each page and each card of the boot-time close so
   * a pass that loses leadership stops instead of writing into a gateway it no
   * longer holds. */
  serving: () => Promise<boolean>;
  workspaces: () => Promise<SlackWorkspace[]>;
  hasScope: (
    gw: SlackGateway,
    teamId: SlackWorkspace,
    scope: string,
  ) => Promise<boolean>;
  reachOf: (agentId: string) => Promise<"ok" | "unlinked" | "off">;
  optIn: OwnerRequestsOptIn;
  agentName: (agentId: string) => Promise<string>;
  ownerName: (
    agentId: string,
    teamId: SlackWorkspace,
  ) => Promise<string | null>;
  addressedTurns: (agentId: string) => AddressedTurnThread[];
  ownerSentBy: (slackUserId: string, ownerSub: string) => Promise<boolean>;
  clickerOf: (
    slackUserId: string,
  ) => Promise<{ sub: string; link: SlackLink } | null>;
  ephemeral: (
    channel: string,
    user: string,
    threadTs: string | undefined,
    text: string,
    teamId: SlackWorkspace,
  ) => Promise<void>;
  userName: (sub: string) => Promise<string | null>;
  holdWindowMs: number;
  ownerActive: (ownerSub: string) => Promise<boolean>;
  networkSettingsUrl: (agentId: string) => string;
  questions?: OwnerQuestionPortsForSlack;
  appUrl: string;
  commandName: string;
}) {
  const { cards } = deps.ports;
  let sweeping = false;
  const locks = new Map<string, Promise<unknown>>();
  const linedTurns = new Map<string, { cardId: string; lineTs: string }>();

  function withOwnerLock<T>(ownerSub: string, run: () => Promise<T>) {
    const prev = locks.get(ownerSub) ?? Promise.resolve();
    const next = prev.then(run, run);
    const settled = next.then(
      () => {},
      () => {},
    );
    locks.set(ownerSub, settled);
    void settled.then(() => {
      if (locks.get(ownerSub) === settled) locks.delete(ownerSub);
    });
    return next;
  }

  async function waitsFor(
    view: Omit<OwnerRequestView, "agentName">,
  ): Promise<boolean> {
    if (view.status !== "pending") return false;
    if (!heldAtGateway(view)) return true;
    return deps.ports.anyoneWaits(view.id).catch(() => true);
  }

  async function rowsOf(card: OwnerCard): Promise<CardRow[]> {
    const rows: CardRow[] = [];
    for (const item of await cards.items(card.id)) {
      if (item.requestKind !== "approval") continue;
      const view = await deps.ports.view(item.requestId);
      if (!view) continue;
      const waits = await waitsFor(view);
      const answeredHere = item.state === "answered";
      const decider = view.decidedBy;
      const deciderName =
        view.status === "resolved" &&
        !answeredHere &&
        decider !== null &&
        decider !== view.ownerSub &&
        !decider.startsWith("system:")
          ? await deps.userName(decider).catch(() => null)
          : null;
      rows.push({
        view: { ...view, agentName: await deps.agentName(view.agentId) },
        nobodyWaits: !waits,
        dismissed: item.state === "dismissed",
        answeredHere,
        deciderName,
      });
    }
    return rows;
  }

  async function workspaceLinks(ownerSub: string) {
    const active = await deps.workspaces();
    const links = await deps.slackLinksOf(ownerSub);
    const answering: OwnerDestination[] = [];
    for (const link of links) {
      const teamId =
        link.teamId ?? (active.length === 1 ? active[0] : undefined);
      if (teamId === undefined || !active.includes(teamId)) continue;
      if ((await deps.linkAnswer(ownerSub, link, teamId)) !== "answers")
        continue;
      answering.push({
        userId: link.externalUserId,
        teamId,
        source: link.source,
      });
    }
    return answering;
  }

  /* UNIT_BOUNDARY_DESCRIPTION: whether the email link a placement chose still
   * answers approvals in its workspace, read again inside the owner's lock right
   * before the Slack write, because an unlink, a turned-off feature or a
   * workspace an operator stopped trusting may have happened while the placement
   * waited. A lost link reads as `lost`, a read that failed as `failed`, so a
   * retry never passes for a loss. A sign-in link is placed as before email
   * pairings counted. */
  async function pairsHere(
    ownerSub: string,
    link: OwnerDestination,
  ): Promise<"answers" | "lost" | "failed"> {
    let links: readonly SlackLink[];
    try {
      links = await deps.slackLinksOf(ownerSub);
    } catch {
      return "failed";
    }
    const slackLink = links.find(
      (candidate) =>
        candidate.externalUserId === link.userId &&
        candidate.teamId === link.teamId,
    );
    if (!slackLink) return "lost";
    try {
      return (await deps.linkAnswer(ownerSub, slackLink, link.teamId)) ===
        "answers"
        ? "answers"
        : "lost";
    } catch {
      return "failed";
    }
  }

  /* UNIT_BOUNDARY_DESCRIPTION: whether a link of the owner could not be read just
   * now, because its switch or its record failed, so an answering set that came
   * back empty is retried by the sweep instead of being taken for a lost route and
   * denying a request nobody could have reached. */
  async function anyUnread(ownerSub: string): Promise<boolean> {
    const links = await deps.slackLinksOf(ownerSub).catch(() => null);
    if (links === null) return true;
    for (const link of links) {
      if (link.source === "oauth") continue;
      const answer = await deps
        .linkAnswer(ownerSub, link, link.teamId ?? "")
        .catch(() => null);
      if (answer === null || answer === "unknown") return true;
    }
    return false;
  }

  /* UNIT_BOUNDARY_DESCRIPTION: the link a card's drawing is maintained through,
   * read inside the owner lock: a card in a workspace where the owner's email
   * pairing cannot answer is left alone, because nothing says which of that
   * workspace's DMs holds the post and a sign-in link must not write into a DM the
   * pairing made; a sign-in owner's card goes to their link in that workspace, as
   * before email pairings counted. */
  async function drawingLinkFor(
    card: OwnerCard,
    links: readonly OwnerDestination[],
  ): Promise<OwnerDestination | undefined> {
    const picked = links.find((link) => link.teamId === card.teamId);
    if (picked === undefined || picked.source === "email") return picked;
    if (card.dmChannel === null) return picked;
    const paired = (
      await deps.slackLinksOf(card.ownerSub).catch(() => [] as SlackLink[])
    ).filter((link) => link.source === "email" && link.teamId === card.teamId);
    if (paired.length === 0) return picked;
    /* UNIT_BOUNDARY_DESCRIPTION: a post is an email pairing's only when the DM
     * holding it is the IM of that pairing's own user, so an owner who is paired
     * in the same workspace under another account keeps the updates main gave
     * their sign-in card. A DM this read could not resolve is unknown, which is
     * never proof, so the sign-in link keeps the card. */
    const gw = await deps.gateway();
    if (!gw) return picked;
    for (const link of paired) {
      const dm = await gw
        .openDirectMessage(link.externalUserId, card.teamId)
        .catch(() => null);
      if (dm !== null && dm === card.dmChannel) return undefined;
    }
    return picked;
  }

  async function renderCard(card: OwnerCard, note: string | null) {
    const rows = await rowsOf(card);
    return ownerCard({
      kind: card.kind,
      agentName: await deps.agentName(card.agentId),
      threads: card.threads,
      rows,
      appUrl: deps.appUrl,
      note,
      manyHosts:
        card.kind === "background"
          ? {
              hosts: await cards
                .hostsBlockedSince({
                  ownerSub: card.ownerSub,
                  agentId: card.agentId,
                  since: startOfUtcDay(),
                })
                .catch(() => 0),
              settingsUrl: deps.networkSettingsUrl(card.agentId),
            }
          : null,
    });
  }

  async function questionViewOf(runId: string): Promise<QuestionData | null> {
    return deps.questions ? deps.questions.view(runId).catch(() => null) : null;
  }

  async function questionShown(
    q: QuestionData,
    answeredHere: boolean,
  ): Promise<OwnerQuestionView> {
    return {
      runId: q.runId,
      subAgentName: q.label ?? (await deps.agentName(q.invocationId)),
      driverName: await deps.agentName(q.driverAgentId),
      question: q.question,
      options: q.options,
      defaultOption: q.defaultOption,
      answerBy: q.answerBy,
      status: q.status,
      answer: q.answer,
      answeredHere,
    };
  }

  async function renderQuestion(card: OwnerCard, note: string | null) {
    const [item] = await cards.items(card.id);
    if (!item) return null;
    const q = await questionViewOf(item.requestId);
    if (!q) return null;
    const drawn = questionCard(
      await questionShown(q, item.state === "answered"),
    );
    return note
      ? { ...drawn, blocks: [...drawn.blocks, noteBlock(note)] }
      : drawn;
  }

  async function cardWaits(card: OwnerCard): Promise<boolean> {
    if (card.kind === "question") {
      const [item] = await cards.items(card.id);
      const q = item ? await questionViewOf(item.requestId) : null;
      return q?.status === "asking";
    }
    return (await rowsOf(card)).some((row) => rowWaits(row.view));
  }

  async function closeCard(
    card: OwnerCard,
    why: "unlinked" | "cards-off",
  ): Promise<void> {
    const gw = await deps.gateway();
    if (gw && card.dmChannel && card.messageTs)
      await gw
        .updateMessage({
          channel: card.dmChannel,
          ts: card.messageTs,
          ...closedCard({
            kind: card.kind,
            agentName: await deps.agentName(card.agentId),
            appUrl: deps.appUrl,
            why,
          }),
          metadata: cardMetadata(card.id),
          teamId: card.teamId,
        })
        .catch((err: unknown) =>
          getLogger().warn(
            { card: card.id, why, code: slackErrorCode(err) },
            "owner_request.close_edit_failed",
          ),
        );
    await cards.close(card.id);
  }

  // UNIT_BOUNDARY_DESCRIPTION: the owner's private list of every request that waits for them, newest first and grouped by agent, the way the web's approvals list has them: a network host or the web searches of one agent as one entry, as on the background card.
  async function listMessage(ownerSub: string) {
    const [ids, runIds, optedOut] = await Promise.all([
      deps.ports.waitingFor(ownerSub).catch(() => []),
      deps.questions
        ? deps.questions.waitingFor(ownerSub).catch(() => [])
        : Promise.resolve([]),
      deps.optIn.mode === "user"
        ? deps.optIn.isOn(ownerSub).then(
            (on) => !on,
            () => false,
          )
        : Promise.resolve(false),
    ]);
    const timed: { agentId: string; at: number; entry: ApprovalsListEntry }[] =
      [];
    const hostRows = new Map<string, CardRow[]>();
    for (const id of ids) {
      const view = await deps.ports.view(id);
      if (!view || view.status !== "pending" || view.ownerSub !== ownerSub)
        continue;
      const waits = await waitsFor(view);
      const row: CardRow = {
        view: { ...view, agentName: await deps.agentName(view.agentId) },
        nobodyWaits: !waits,
        dismissed: false,
        answeredHere: false,
        deciderName: null,
      };
      const at = Date.parse(view.createdAt);
      const hostKey = hostRowKey(view);
      if (hostKey !== null) {
        const key = `${view.cardAgentId} ${hostKey}`;
        const known = hostRows.get(key);
        if (known) {
          known.push(row);
          continue;
        }
        const rows = [row];
        hostRows.set(key, rows);
        timed.push({
          agentId: view.cardAgentId,
          at,
          entry: { kind: "host", rows },
        });
        continue;
      }
      timed.push({
        agentId: view.cardAgentId,
        at,
        entry: { kind: "request", row },
      });
    }
    for (const runId of runIds) {
      const q = await questionViewOf(runId);
      if (!q || q.status !== "asking" || q.ownerSub !== ownerSub) continue;
      timed.push({
        agentId: q.driverAgentId,
        at: Date.parse(q.askedAt),
        entry: { kind: "question", view: await questionShown(q, false) },
      });
    }
    timed.sort((a, b) => b.at - a.at);
    const byAgent = new Map<string, ApprovalsListEntry[]>();
    for (const { agentId, entry } of timed)
      byAgent.set(agentId, [...(byAgent.get(agentId) ?? []), entry]);
    const agents = [];
    for (const [agentId, entries] of byAgent)
      agents.push({ name: await deps.agentName(agentId), entries });
    const list = approvalsList({
      agents,
      appUrl: deps.appUrl,
      cardsOff: optedOut
        ? { onCommand: `/${deps.commandName} approvals on` }
        : null,
    });
    const keyed = keyButtons(list.blocks, { list: true }, buttonKey);
    try {
      await cards.saveListButtons(ownerSub, keyed.buttons);
    } catch (err) {
      getLogger().warn(
        { ownerSub, code: slackErrorCode(err) },
        "owner_request.list_buttons_failed",
      );
      return list;
    }
    return { text: list.text, blocks: keyed.blocks };
  }

  /* UNIT_BOUNDARY_DESCRIPTION: whether a click in this workspace may answer for
   * the owner: only through a link of theirs that answers approvals there. Null
   * when it may; else the private note the clicker gets, and whether that note is
   * one main gives too. A stranger and a link that answers nothing because the
   * owner turned cards off get main's words and are refused before any email
   * guard runs; an email pairing that may not answer here is the one case the
   * pairing adds, and it is decided inside the owner lock. */
  async function clickRefusal(input: {
    clicker: { sub: string; link: SlackLink } | null;
    ownerSub: string;
    agentId: string;
    teamId: SlackWorkspace;
  }): Promise<{ note: string; main: boolean } | null> {
    const { clicker } = input;
    if (clicker?.sub !== input.ownerSub) {
      const owner = await deps.ownerName(input.agentId, input.teamId);
      return {
        note: `Only ${owner ?? "the agent's owner"} can answer this.`,
        main: true,
      };
    }
    const answer = await deps.linkAnswer(
      clicker.sub,
      clicker.link,
      input.teamId,
    );
    if (answer === "answers") return null;
    if (answer === "off")
      return {
        note: `Run /${deps.commandName} login once, so your answers in Slack count.`,
        main: true,
      };
    return { note: emailOnlyRefusal(), main: false };
  }

  function emailOnlyRefusal(): string {
    return `Run /${deps.commandName} login once: your Slack account here was linked by email, and that link does not verify this account in this workspace, so your answers here do not count until you do.`;
  }

  /* UNIT_BOUNDARY_DESCRIPTION: the note an email pairing's click gets when the
   * drawing it names, the workspace the click came from and the link that answers
   * now are not one workspace; null when they are. A clicker read that failed
   * refuses, because an inconclusive read must not grant a decision. */
  async function pairedClickNote(input: {
    clicker: { sub: string; link: SlackLink } | null | undefined;
    ownerSub: string;
    agentId: string;
    teamId: SlackWorkspace;
    drawnIn: string | undefined;
  }): Promise<string | null> {
    if (input.clicker === undefined) return emailOnlyRefusal();
    const refused = await clickRefusal({
      clicker: input.clicker,
      ownerSub: input.ownerSub,
      agentId: input.agentId,
      teamId: input.teamId,
    });
    if (refused) return refused.note;
    const link = input.clicker?.link;
    return link?.source === "email" &&
      link.teamId === input.teamId &&
      input.drawnIn === input.teamId
      ? null
      : emailOnlyRefusal();
  }

  // UNIT_BOUNDARY_DESCRIPTION: the request ids a keyed button names, with the workspace its card was drawn in so an email click can check it, and an approvals list's button by the clicker's own list drawings of the last day. Null, with the note the clicker gets, when the drawing that holds the key is gone.
  async function requestsOfTarget(
    target: ButtonTarget,
    slackUserId: string,
  ): Promise<
    { ids: string[]; drawnIn?: string; list?: true } | { note: string }
  > {
    if (target.kind === "requests") return { ids: target.ids };
    if (target.kind === "card") {
      const drawn = await cards
        .buttonRequests({ cardId: target.cardId, key: target.key })
        .catch(() => null);
      return drawn
        ? { ids: drawn.ids, drawnIn: drawn.teamId }
        : {
            note: "This card changed after it was drawn, so this button no longer knows its requests. Use the card as it is now, or answer in the app.",
          };
    }
    const clicker = await deps.clickerOf(slackUserId).catch(() => null);
    const ids = clicker
      ? await cards
          .listButtonRequests(clicker.sub, target.key)
          .catch(() => null)
      : null;
    return ids
      ? { ids, list: true }
      : {
          note: `This list is too old to answer from. Run /${deps.commandName} approvals again, or answer in the app.`,
        };
  }

  async function show(
    card: OwnerCard,
    link: { userId: string; teamId: SlackWorkspace },
    repost: boolean,
    note: string | null = null,
  ): Promise<Shown> {
    const gw = await deps.gateway();
    if (!gw) return "failed";
    const drawn =
      card.kind === "question"
        ? await renderQuestion(card, note)
        : await renderCard(card, note);
    if (!drawn) return "failed";
    const keyed = keyButtons(drawn.blocks, { card: card.id }, buttonKey);
    const rendered = { text: drawn.text, blocks: keyed.blocks };
    const metadata = cardMetadata(card.id);
    try {
      await cards.setDrawn(card.id, {
        buttons: keyed.buttons,
        agentName: await deps.agentName(card.agentId),
      });
      if (card.messageTs && card.dmChannel && !repost) {
        await gw.updateMessage({
          channel: card.dmChannel,
          ts: card.messageTs,
          ...rendered,
          metadata,
          teamId: link.teamId,
        });
        return "edited";
      }
      if (!(await deps.hasScope(gw, link.teamId, "im:write")))
        return "unreachable";
      const channel =
        card.dmChannel ??
        (await gw.openDirectMessage(link.userId, link.teamId));
      if (card.messageTs && card.dmChannel)
        await gw
          .deleteMessage(card.dmChannel, card.messageTs, link.teamId)
          .catch(() => false);
      const posted = await gw.postMessage({
        channel,
        ...rendered,
        metadata,
        teamId: link.teamId,
        unfurlLinks: false,
        unfurlMedia: false,
      });
      if (!posted) return "failed";
      await cards.setPosted(card.id, {
        dmChannel: channel,
        messageTs: posted.ts,
        postedAt: new Date(),
      });
      card.dmChannel = channel;
      card.messageTs = posted.ts;
      getLogger().info(
        {
          card: card.id,
          kind: card.kind,
          agentId: card.agentId,
          teamId: link.teamId,
          blocks: rendered.blocks.length,
          repost,
        },
        "owner_request.card_posted",
      );
      return "posted";
    } catch (err) {
      const unreachable = lasting(err);
      getLogger().warn(
        { card: card.id, teamId: link.teamId, lasting: unreachable },
        "owner_request.card_post_failed",
      );
      return unreachable ? "unreachable" : "failed";
    }
  }

  // UNIT_BOUNDARY_DESCRIPTION: draws the note of a click into the clicked card, which keeps it until its next drawing, because Slack may hide a private note in the owner's DM with the app. Only an open card of the clicker's own, in a workspace where it can be drawn; false otherwise, so the click falls back to the private note.
  async function noteOnCard(
    findCard: (ownerSub: string) => Promise<OwnerCard | undefined>,
    slackUserId: string,
    workspace: SlackWorkspace,
    note: string,
  ): Promise<boolean> {
    const clicker = await deps.clickerOf(slackUserId).catch(() => null);
    if (!clicker) return false;
    return withOwnerLock(clicker.sub, async () => {
      const card = await findCard(clicker.sub);
      if (!card?.messageTs) return false;
      /* UNIT_BOUNDARY_DESCRIPTION: a note from an email pairing stays in the DM
       * the card was posted to, because that link answers there alone; a sign-in
       * link's note goes to the card as it did before email pairings counted. */
      if (clicker.link.source === "email" && card.teamId !== workspace)
        return false;
      const link = await drawingLinkFor(
        card,
        await workspaceLinks(clicker.sub),
      );
      if (!link) return false;
      return (await show(card, link, false, note)) === "edited";
    }).catch(() => false);
  }

  // UNIT_BOUNDARY_DESCRIPTION: the card's threads after a request joined it: each open addressed turn in the card's workspace names its thread on the card and records the request there, because any of them may have sent it, while a thread whose turn is not open keeps what it held. A request that comes again to a thread where a Stop ended it is no longer stopped there, because the person there started the work again. `added` says whether a thread is new to the card.
  function threadsWith(
    card: OwnerCard,
    turns: AddressedTurnThread[],
    teamId: SlackWorkspace,
    requestId: string,
  ): { threads: OwnerCardThread[]; added: boolean } {
    const threads = [...card.threads];
    let added = false;
    for (const turn of turns) {
      if (turn.teamId !== teamId) continue;
      const known = threads.find(
        (t) => t.channelId === turn.channelId && t.threadTs === turn.threadTs,
      );
      if (known) {
        known.askers = [...new Set([...known.askers, ...turn.askers])];
        if (known.requestIds && !known.requestIds.includes(requestId))
          known.requestIds = [...known.requestIds, requestId];
        if (known.stoppedIds?.includes(requestId))
          known.stoppedIds = known.stoppedIds.filter((id) => id !== requestId);
        continue;
      }
      threads.push({
        channelId: turn.channelId,
        threadTs: turn.threadTs,
        teamId: turn.teamId,
        startedBy: turn.startedBy,
        startedByName: null,
        askers: turn.askers,
        requestIds: [requestId],
        lineTs: null,
        releasedAt: null,
        wentOnAt: null,
      });
      added = true;
    }
    return { threads, added };
  }

  async function withPermalinks(threads: OwnerCardThread[]): Promise<void> {
    const gw = await deps.gateway();
    if (!gw) return;
    for (const thread of threads) {
      if (thread.permalink) continue;
      const permalink = await gw
        .getPermalink(thread.channelId, thread.threadTs, thread.teamId)
        .catch((err: unknown) => {
          getLogger().warn(
            { channelId: thread.channelId, code: slackErrorCode(err) },
            "owner_request.permalink_failed",
          );
          return null;
        });
      if (permalink) thread.permalink = permalink;
    }
  }

  // UNIT_BOUNDARY_DESCRIPTION: the states of one thread's line, from the rows of the requests that thread holds: `open` for a thread whose turn is still open and whose person did not press "Don't wait", which says that the agent asked while anyone waits on a pending request, and `closed` for any other thread, which never says that the agent asked, because nobody there waits. Both say that the agent went on without the step while a request is pending, and how the requests ended once none is.
  function lineStatesOf(rows: readonly CardRow[]): {
    open: ThreadLineState;
    closed: ThreadLineState;
  } {
    const pending = rows.filter((row) => row.view.status === "pending");
    if (pending.length === 0) {
      const ended: ThreadLineState = {
        kind: "ended",
        outcome: lineOutcomeOf(rows.map((row) => row.view)),
      };
      return { open: ended, closed: ended };
    }
    const until = pending
      .map((row) => row.view.expiresAt)
      .sort()
      .at(-1)!;
    const wentOn: ThreadLineState = { kind: "went-on", until };
    return {
      open: pending.some((row) => !row.nobodyWaits)
        ? { kind: "asked" }
        : wentOn,
      closed: wentOn,
    };
  }

  function sameThread(
    a: { teamId: string; channelId: string; threadTs: string },
    b: { teamId: string; channelId: string; threadTs: string },
  ): boolean {
    return (
      a.teamId === b.teamId &&
      a.channelId === b.channelId &&
      a.threadTs === b.threadTs
    );
  }

  // UNIT_BOUNDARY_DESCRIPTION: gives a turn's line, posted for an earlier turn card that sealed, to the new turn card of the same turn, and takes it from the earlier card, so the line follows the card that holds the turn's waiting request and the earlier card never draws it again.
  async function takeOverLine(
    card: OwnerCard,
    thread: OwnerCardThread,
    from: { cardId: string; lineTs: string },
  ): Promise<void> {
    thread.lineTs = from.lineTs;
    const earlier = (
      await cards.findOpenCards({
        ownerSub: card.ownerSub,
        agentId: card.agentId,
        kind: "turn",
      })
    ).find((open) => open.id === from.cardId);
    const held = earlier?.threads.find(
      (t) => sameThread(t, thread) && t.lineTs === from.lineTs,
    );
    if (earlier && held) {
      held.lineTs = null;
      await cards.setThreads(earlier.id, earlier.threads);
    }
  }

  async function postCardLink(
    turn: AddressedTurnThread,
    card: OwnerCard,
    ownerSub: string,
  ): Promise<void> {
    if (
      !turn.startedBy ||
      !card.dmChannel ||
      !card.messageTs ||
      !(await deps.ownerSentBy(turn.startedBy, ownerSub).catch(() => false))
    )
      return;
    const gw = await deps.gateway();
    const permalink = gw
      ? await gw
          .getPermalink(card.dmChannel, card.messageTs, card.teamId)
          .catch(() => null)
      : null;
    await deps
      .ephemeral(
        turn.channelId,
        turn.startedBy,
        turn.threadTs,
        `Your card for this request: ${permalink ?? slackRedirect(card.teamId, card.dmChannel)}`,
        turn.teamId,
      )
      .catch(() => {});
  }

  // UNIT_BOUNDARY_DESCRIPTION: posts the line of each open addressed turn of the card's agent in the card's workspace that has none yet, and records it only once it is posted, so a failed post is tried again at the next placement; the owner's lock orders placements, so a line is never posted twice. Only a thread the card names gets a line, because only a thread that was open when a request came holds it; a turn that opened after the placement read the open turns waits for a request of its own. A turn whose line an earlier, sealed turn card posted gives that line to this card. A thread that was released and is addressed again, because its person wrote again, waits again, so its line asks again. The person who started the turn, when that is the owner, gets a private link to the card with a posted or taken-over line.
  async function postLines(card: OwnerCard, ownerSub: string) {
    const gw = await deps.gateway();
    if (!gw) return;
    const agentName = await deps.agentName(card.agentId);
    const ownerName = await deps.ownerName(card.agentId, card.teamId);
    const turns = deps.addressedTurns(card.agentId);
    let changed = false;
    let redraw = false;
    for (const turn of turns) {
      if (turn.teamId !== card.teamId) continue;
      if (turn.channelId === card.dmChannel) continue;
      const thread = card.threads.find((t) => sameThread(t, turn));
      if (!thread) continue;
      const lined = linedTurns.get(turn.turnKey);
      if (lined) {
        if (thread.releasedAt && thread.lineTs) {
          thread.releasedAt = null;
          changed = true;
          redraw = true;
        }
        if (lined.cardId !== card.id && !thread.lineTs) {
          await takeOverLine(card, thread, lined);
          linedTurns.set(turn.turnKey, {
            cardId: card.id,
            lineTs: lined.lineTs,
          });
          changed = true;
          redraw = true;
          await postCardLink(turn, card, ownerSub);
        }
        continue;
      }
      const release = {
        teamId: turn.teamId,
        channelId: turn.channelId,
        threadTs: turn.threadTs,
      };
      const line = threadLine({
        agentName,
        ownerName,
        state: { kind: "asked" },
        release,
      });
      try {
        const posted = await gw.postMessage({
          channel: turn.channelId,
          threadTs: turn.threadTs,
          ...line,
          metadata: cardMetadata(card.id),
          teamId: turn.teamId,
        });
        if (posted) {
          thread.lineTs = posted.ts;
          thread.releasedAt = null;
          linedTurns.set(turn.turnKey, { cardId: card.id, lineTs: posted.ts });
          changed = true;
          await postCardLink(turn, card, ownerSub);
        }
      } catch (err) {
        getLogger().warn(
          {
            card: card.id,
            channelId: turn.channelId,
            code: slackErrorCode(err),
          },
          "owner_request.line_post_failed",
        );
      }
    }
    if (changed) await cards.setThreads(card.id, card.threads);
    if (redraw) await refreshLines(card);
  }

  async function refreshLines(card: OwnerCard) {
    const gw = await deps.gateway();
    if (!gw) return;
    const rows = await rowsOf(card);
    const turns = deps.addressedTurns(card.agentId);
    const agentName = await deps.agentName(card.agentId);
    const ownerName = await deps.ownerName(card.agentId, card.teamId);
    let changed = false;
    for (const thread of card.threads) {
      if (!thread.lineTs) continue;
      const states = lineStatesOf(
        rows.filter((row) => threadHolds(thread, row.view.id)),
      );
      const open =
        !thread.releasedAt && turns.some((turn) => sameThread(turn, thread));
      const state = open ? states.open : states.closed;
      const line = threadLine({
        agentName,
        ownerName,
        state,
        release: {
          teamId: thread.teamId,
          channelId: thread.channelId,
          threadTs: thread.threadTs,
        },
      });
      await gw
        .updateMessage({
          channel: thread.channelId,
          ts: thread.lineTs,
          ...line,
          metadata: cardMetadata(card.id),
          teamId: thread.teamId,
        })
        .catch((err: unknown) =>
          getLogger().warn(
            { card: card.id, code: slackErrorCode(err) },
            "owner_request.line_edit_failed",
          ),
        );
      if (state.kind === "went-on" && !thread.wentOnAt) {
        thread.wentOnAt = new Date().toISOString();
        changed = true;
      }
      if (state.kind === "asked" && thread.wentOnAt) {
        thread.wentOnAt = null;
        changed = true;
      }
    }
    if (changed) await cards.setThreads(card.id, card.threads);
  }

  async function redrawLines(
    which: (thread: OwnerCardThread) => boolean,
  ): Promise<void> {
    for (const card of await cards.openCards(500)) {
      if (
        card.kind !== "turn" ||
        !card.threads.some((thread) => thread.lineTs && which(thread))
      )
        continue;
      await withOwnerLock(card.ownerSub, async () => {
        const fresh = (
          await cards.findOpenCards({
            ownerSub: card.ownerSub,
            agentId: card.agentId,
            kind: "turn",
          })
        ).find((open) => open.id === card.id);
        if (fresh) await refreshLines(fresh);
      }).catch((err: unknown) =>
        getLogger().warn(
          { card: card.id, code: slackErrorCode(err) },
          "owner_request.line_redraw_failed",
        ),
      );
    }
  }

  const FINAL_STATES: ReadonlySet<string> = new Set([
    "settled",
    "answered",
    "dismissed",
  ]);
  const DAY_MS = 24 * 60 * 60 * 1000;

  type ItemOutcome = "answered" | "settled" | "dismissed";

  function settledWhere(
    view: Omit<OwnerRequestView, "agentName">,
    outcome: ItemOutcome,
  ): "slack" | "app" | "expiry" | "system" {
    if (outcome !== "settled") return "slack";
    if (view.status === "expired") return "expiry";
    return view.decidedBy?.startsWith("system:") ? "system" : "app";
  }

  // UNIT_BOUNDARY_DESCRIPTION: the threads that get a reply after an allow of one request: a turn card's threads whose line said that the agent went on without the step, that held the request, and where no Stop ended the request since it last came there. A request of a sub-agent or an Environment gets no reply, because a new try in the thread does not send it again.
  function lateAllowThreads(
    card: OwnerCard,
    view: Omit<OwnerRequestView, "agentName">,
  ): OwnerCardThread[] {
    if (card.kind !== "turn" || view.from !== null) return [];
    return card.threads.filter(
      (t) =>
        t.lineTs !== null &&
        t.wentOnAt !== null &&
        threadHolds(t, view.id) &&
        !t.stoppedIds?.includes(view.id),
    );
  }

  // UNIT_BOUNDARY_DESCRIPTION: posts the reply after a late allow in one thread, once per thread for one click. It mentions only the people who asked there and are not the owner, and it posts nothing when no such person is left, because the owner clicked and knows. It names the owner only when the owner gave the answer.
  async function postLateAllow(
    card: OwnerCard,
    thread: OwnerCardThread,
    view: Omit<OwnerRequestView, "agentName">,
    replied: Set<string>,
  ): Promise<void> {
    const key = `${thread.teamId} ${thread.channelId} ${thread.threadTs}`;
    if (replied.has(key)) return;
    replied.add(key);
    const gw = await deps.gateway();
    if (!gw) return;
    const askers: string[] = [];
    for (const asker of thread.askers)
      if (!(await deps.ownerSentBy(asker, card.ownerSub).catch(() => false)))
        askers.push(asker);
    if (askers.length === 0) return;
    const decided = view.resolvedAt ? Date.parse(view.resolvedAt) : Date.now();
    const reply = lateAllowReply({
      agentName: await deps.agentName(card.agentId),
      ownerName:
        view.decidedBy === view.ownerSub
          ? await deps.ownerName(card.agentId, card.teamId)
          : null,
      askers,
      botUserId: await gw.getBotUserId(thread.teamId).catch(() => null),
      askBy:
        view.verdict === "allow_once"
          ? new Date(decided + deps.holdWindowMs).toISOString()
          : null,
    });
    await gw
      .postMessage({
        channel: thread.channelId,
        threadTs: thread.threadTs,
        ...reply,
        metadata: cardMetadata(card.id),
        teamId: thread.teamId,
      })
      .catch((err: unknown) =>
        getLogger().warn(
          { card: card.id, code: slackErrorCode(err) },
          "owner_request.late_allow_failed",
        ),
      );
  }

  async function applyCloseRule(card: OwnerCard): Promise<void> {
    if (card.kind === "background" || card.kind === "question") return;
    const rows = await rowsOf(card);
    if (rows.some((row) => rowWaits(row.view))) return;
    if (card.kind === "turn") {
      await cards.seal(card.id);
      if (rows.some(rowOffersRule)) return;
    }
    await cards.close(card.id);
  }

  // UNIT_BOUNDARY_DESCRIPTION: settles one request's items on every card that holds them, under the owner's lock: the item's state, the card drawn again, the thread lines, the reply after a late allow, which `replied` keeps to one per thread for all requests of one click, one log line, and the close rule. An item in a final state is left alone, so a click and the settle event never both edit a card; a card that cannot be edited keeps the item's old state, so the sweep tries again.
  async function settleItems(
    view: Omit<OwnerRequestView, "agentName">,
    outcome: ItemOutcome,
    replied = new Set<string>(),
  ): Promise<void> {
    const links = await workspaceLinks(view.ownerSub);
    const allowed =
      view.status === "resolved" &&
      (view.verdict === "allow_once" || view.verdict === "allow");
    for (const card of await cards.cardsOfRequest(view.id)) {
      const item = (await cards.items(card.id)).find(
        (it) => it.requestId === view.id,
      );
      if (!item || FINAL_STATES.has(item.state)) continue;
      const next: OwnerCardItem["state"] =
        outcome === "settled" &&
        view.status === "expired" &&
        (view.kind === "ext_authz" || view.kind === "web_search")
          ? "rule"
          : outcome;
      if (item.state === next) continue;
      const lateThreads =
        allowed && item.state === "waiting" ? lateAllowThreads(card, view) : [];
      await cards.setItemState(card.id, view.id, next);
      const link = await drawingLinkFor(card, links);
      if (link && card.messageTs) {
        const shown = await show(card, link, false);
        if (shown === "failed" || shown === "unreachable") {
          await cards.setItemState(card.id, view.id, item.state);
          continue;
        }
      }
      await cards.touch(card.id);
      if (card.kind === "turn") {
        await refreshLines(card);
        for (const thread of lateThreads)
          await postLateAllow(card, thread, view, replied);
      }
      const held = card.threads.filter((t) => threadHolds(t, view.id));
      getLogger().info(
        {
          card: card.id,
          kind: card.kind,
          approvalId: view.id,
          settled: view.status === "expired" ? "expired" : view.verdict,
          where: settledWhere(view, outcome),
          ...(card.kind === "turn"
            ? {
                waited: held.some((t) => t.wentOnAt === null),
                released: held.some((t) => t.releasedAt !== null),
                lateAllow: lateThreads.length > 0,
              }
            : {}),
          delayMs: card.postedAt ? Date.now() - card.postedAt.getTime() : null,
        },
        "owner_request.card_settled",
      );
      await applyCloseRule(card);
    }
  }

  async function sweepCard(card: OwnerCard): Promise<void> {
    if (
      !(await deps.optIn.isOn(card.ownerSub).catch(() => true)) &&
      !(await cardWaits(card))
    ) {
      await closeCard(card, "cards-off");
      return;
    }
    const links = await workspaceLinks(card.ownerSub);
    const link = await drawingLinkFor(card, links);
    if (
      !card.messageTs &&
      link &&
      Date.now() - card.createdAt.getTime() > 60_000
    )
      await show(card, link, false);
    let settledHere = false;
    for (const item of await cards.items(card.id)) {
      if (FINAL_STATES.has(item.state)) continue;
      if (item.requestKind === "question") {
        const q = await questionViewOf(item.requestId);
        if (q && q.status !== "asking") await settleQuestionItems(q, "settled");
        continue;
      }
      const view = await deps.ports.view(item.requestId);
      if (!view || view.status === "pending") continue;
      if (item.state === "rule" && view.status === "expired") continue;
      await settleItems(view, "settled");
      settledHere = true;
    }
    await applyCloseRule(card);
    if (
      card.kind !== "call" &&
      !settledHere &&
      Date.now() - card.lastChange.getTime() > DAY_MS &&
      !(await cardWaits(card))
    )
      await cards.close(card.id);
  }

  // UNIT_BOUNDARY_DESCRIPTION: settles a question's card in every workspace once the question closed, under the owner's lock: the card says how it ended and closes. An item already settled is left alone; a card that cannot be edited keeps its old state, so the sweep tries again. The note of a click on the card in one workspace goes into that card's last drawing; true when it did.
  async function settleQuestionItems(
    q: QuestionData,
    outcome: "answered" | "settled",
    note: { teamId: string; text: string } | null = null,
  ): Promise<boolean> {
    let noted = false;
    const links = await workspaceLinks(q.ownerSub);
    for (const card of await cards.cardsOfRequest(q.runId)) {
      const item = (await cards.items(card.id)).find(
        (it) => it.requestId === q.runId,
      );
      if (!item || FINAL_STATES.has(item.state)) continue;
      await cards.setItemState(card.id, q.runId, outcome);
      const link = await drawingLinkFor(card, links);
      if (link && card.messageTs) {
        const text = note?.teamId === card.teamId ? note.text : null;
        const shown = await show(card, link, false, text);
        if (shown === "failed" || shown === "unreachable") {
          await cards.setItemState(card.id, q.runId, item.state);
          continue;
        }
        if (text) noted = true;
      }
      getLogger().info(
        {
          card: card.id,
          kind: card.kind,
          runId: q.runId,
          settled: q.status,
          where:
            outcome === "answered"
              ? "slack"
              : q.status === "stopped"
                ? "stopped"
                : q.answer?.by === "default"
                  ? "deadline"
                  : "app",
          delayMs: card.postedAt ? Date.now() - card.postedAt.getTime() : null,
        },
        "owner_request.card_settled",
      );
      await cards.close(card.id);
    }
    return noted;
  }

  async function placeQuestionOn(
    q: QuestionData,
    link: OwnerDestination,
  ): Promise<boolean> {
    if (
      link.source === "email" &&
      (await pairsHere(q.ownerSub, link)) !== "answers"
    )
      return false;
    const card =
      (await cards.cardsOfRequest(q.runId)).find(
        (held) => held.kind === "question" && held.teamId === link.teamId,
      ) ??
      (await cards.createCard({
        ownerSub: q.ownerSub,
        agentId: q.driverAgentId,
        teamId: link.teamId,
        kind: "question",
      }));
    await cards.addItem(card.id, {
      requestKind: "question",
      requestId: q.runId,
      host: null,
    });
    const shown = await show(card, link, false);
    return shown === "posted" || shown === "edited";
  }

  async function hostWaits(
    card: OwnerCard,
    view: Omit<OwnerRequestView, "agentName">,
  ): Promise<boolean> {
    const key = hostRowKey(view);
    if (key === null) return false;
    for (const item of await cards.items(card.id)) {
      if (item.host !== view.host || item.requestId === view.id) continue;
      const other = await deps.ports.view(item.requestId);
      if (
        other?.status === "pending" &&
        other.refusedIn === null &&
        hostRowKey(other) === key
      )
        return true;
    }
    return false;
  }

  // UNIT_BOUNDARY_DESCRIPTION: places one request on its card in one workspace, under the owner's lock. It reads the request again inside the lock, because a settle or a raise may have run since the placement began: a request that settled gets no card and no ping, and a `background` or call placement of a request that a raise moved to the `turn` route, or that a turn card already holds, is skipped.
  async function placeOn(
    id: string,
    kind: OwnerCardKind,
    link: OwnerDestination,
  ): Promise<{ card: OwnerCard | null; shown: Shown | "skipped" | "lost" }> {
    const view = await deps.ports.view(id);
    if (!view || view.status !== "pending")
      return { card: null, shown: "skipped" };
    if (link.source === "email") {
      const answer = await pairsHere(view.ownerSub, link);
      if (answer === "lost") return { card: null, shown: "lost" };
      if (answer === "failed") return { card: null, shown: "failed" };
    }
    if (
      kind !== "turn" &&
      (view.route === "turn" ||
        (await cards.cardsOfRequest(view.id)).some(
          (held) => held.kind === "turn",
        ))
    )
      return { card: null, shown: "skipped" };
    if (kind === "turn")
      for (const held of await cards.cardsOfRequest(view.id)) {
        if (
          (held.kind !== "background" && held.kind !== "call") ||
          held.teamId !== link.teamId ||
          !(await cards.removeItem(held.id, view.id))
        )
          continue;
        await cards.touch(held.id);
        if (held.kind === "call") await cards.close(held.id);
        else if (held.messageTs) await show(held, link, false);
      }
    const card =
      kind === "call"
        ? ((await cards.cardsOfRequest(view.id)).find(
            (held) => held.kind === "call" && held.teamId === link.teamId,
          ) ??
          (await cards.createCard({
            ownerSub: view.ownerSub,
            agentId: view.cardAgentId,
            teamId: link.teamId,
            kind,
          })))
        : await cards.openCard({
            ownerSub: view.ownerSub,
            agentId: view.cardAgentId,
            teamId: link.teamId,
            kind,
          });
    const hostWaited =
      kind === "background" ? await hostWaits(card, view) : false;
    const isNewRow = await cards.addItem(card.id, {
      requestKind: "approval",
      requestId: view.id,
      host: view.host,
    });
    if (isNewRow) await cards.touch(card.id);
    let newThread = false;
    if (kind === "turn") {
      const merged = threadsWith(
        card,
        deps.addressedTurns(view.cardAgentId),
        link.teamId,
        view.id,
      );
      newThread = merged.added;
      await withPermalinks(merged.threads);
      card.threads = merged.threads;
      await cards.setThreads(card.id, card.threads);
    }
    const stale =
      card.postedAt !== null &&
      Date.now() - card.postedAt.getTime() > REPOST_AFTER_MS;
    const waits = view.status === "pending" && view.refusedIn === null;
    const repost =
      stale && (kind === "turn" ? newThread : isNewRow && waits && !hostWaited);
    const shown = await show(card, link, repost);
    if (kind === "turn" && shown !== "unreachable")
      await postLines(card, view.ownerSub);
    return { card, shown };
  }

  // UNIT_BOUNDARY_DESCRIPTION: places a request on its card in every workspace where the owner is linked, one owner lock per workspace; a turn card goes only to the workspaces of the open addressed turns of the card's agent, which for a sub-agent's request is the agent it surfaces on, so what a request carries never reaches another workspace's Slack, and in both when two such turns are open, because the gate cannot tell which turn asked. A turn request with no link of the owner there that no open card holds yet is denied at once, with no thread line, so a request already on a card stays for its owner after its turn ended; so is a turn card that no workspace can post for a lasting reason, so no thread waits for a card that never comes; while one workspace shows the card, or may still show it after a passing error, the requests keep waiting.
  async function placeEverywhere(
    view: Omit<OwnerRequestView, "agentName">,
    kind: OwnerCardKind,
  ): Promise<number> {
    const linked = await workspaceLinks(view.ownerSub).catch(
      () => [] as OwnerDestination[],
    );
    const turnTeams =
      kind === "turn"
        ? new Set(
            deps.addressedTurns(view.cardAgentId).map((turn) => turn.teamId),
          )
        : null;
    const links = turnTeams
      ? linked.filter((link) => turnTeams.has(link.teamId))
      : linked;
    const refuseUnreached = async () => {
      await withOwnerLock(view.ownerSub, async () => {
        if ((await cards.cardsOfRequest(view.id)).length === 0)
          await deps.ports.refuseUnreachable(view.id);
      }).catch(() => false);
    };
    if (kind === "turn" && links.length === 0) {
      if (await anyUnread(view.ownerSub)) return 0;
      await refuseUnreached();
      return 0;
    }
    const outcomes: {
      card: OwnerCard | null;
      shown: Shown | "skipped" | "lost";
    }[] = [];
    for (const link of links)
      outcomes.push(
        await withOwnerLock(view.ownerSub, () =>
          placeOn(view.id, kind, link),
        ).catch((err: unknown) => {
          getLogger().warn(
            { approvalId: view.id, code: slackErrorCode(err) },
            "owner_request.place_failed",
          );
          return { card: null, shown: "failed" as const };
        }),
      );
    if (
      kind === "turn" &&
      outcomes.length > 0 &&
      outcomes.every((outcome) => outcome.shown === "unreachable")
    )
      await withOwnerLock(view.ownerSub, async () => {
        const refused = new Set<string>();
        for (const { card } of outcomes)
          for (const item of card ? await cards.items(card.id) : []) {
            if (refused.has(item.requestId)) continue;
            refused.add(item.requestId);
            await deps.ports
              .refuseUnreachable(item.requestId)
              .catch(() => false);
          }
      });
    const placed = outcomes.filter(
      ({ shown }) => shown === "posted" || shown === "edited",
    ).length;
    /* UNIT_BOUNDARY_DESCRIPTION: an email route that was lost while the placement
     * waited ends like main's no-route case, so no thread waits for a card that
     * cannot come, and only when nothing else in the turn's own workspaces can
     * take the card; a settled request's skip, a read that failed or an unread
     * switch is retried by the sweep instead. */
    if (
      kind === "turn" &&
      placed === 0 &&
      outcomes.some((outcome) => outcome.shown === "lost") &&
      outcomes.every(
        (outcome) =>
          outcome.shown === "lost" || outcome.shown === "unreachable",
      )
    ) {
      const remaining = (await workspaceLinks(view.ownerSub)).filter(
        (link) => turnTeams === null || turnTeams.has(link.teamId),
      );
      if (remaining.length === 0 && !(await anyUnread(view.ownerSub)))
        await refuseUnreached();
    }
    return placed;
  }

  const api = {
    async place(approvalId: string): Promise<{ placed: number }> {
      const view = await deps.ports.view(approvalId);
      if (!view || view.status !== "pending" || !view.route)
        return { placed: 0 };
      const route: OwnerCardKind =
        view.route === "background" && view.kind === "mcp_tool_call"
          ? "call"
          : view.route;
      if (
        (await deps.reachOf(view.cardAgentId).catch(() => "unlinked")) !== "ok"
      )
        return { placed: 0 };
      if (
        route === "background" &&
        view.host !== null &&
        (view.kind === "ext_authz" || view.kind === "web_search") &&
        (await cards
          .dismissed({
            ownerSub: view.ownerSub,
            agentId: view.agentId,
            host: view.host,
          })
          .catch(() => false))
      )
        return { placed: 0 };
      return { placed: await placeEverywhere(view, route) };
    },

    // UNIT_BOUNDARY_DESCRIPTION: draws the cards and thread lines of a request's agent again after its waits changed. A `turn` request that someone waits on again is placed again, because a retry from a turn that opened since may have joined it; a request whose last wait ended is not, so the threads that are open now never get a request they did not send.
    async waitChanged(approvalId: string): Promise<void> {
      const view = await deps.ports.view(approvalId);
      if (!view) return;
      if (
        view.status === "pending" &&
        view.route === "turn" &&
        (await waitsFor(view)) &&
        (await deps.reachOf(view.cardAgentId).catch(() => "unlinked")) === "ok"
      )
        await placeEverywhere(view, "turn");
      await withOwnerLock(view.ownerSub, async () => {
        for (const kind of ["turn", "background", "call"] as const) {
          for (const card of await cards.findOpenCards({
            ownerSub: view.ownerSub,
            agentId: view.cardAgentId,
            kind,
          })) {
            const links = await workspaceLinks(view.ownerSub);
            const link = await drawingLinkFor(card, links);
            if (link && card.messageTs) await show(card, link, false);
            if (kind === "turn") await refreshLines(card);
          }
        }
      }).catch((err: unknown) =>
        getLogger().warn(
          { approvalId, code: slackErrorCode(err) },
          "owner_request.wait_changed_failed",
        ),
      );
    },

    async answer(input: {
      target: ButtonTarget;
      answer: OwnerAnswer;
      slackUserId: string;
      teamId: SlackWorkspace;
      reply: SlackPrivateReply;
    }): Promise<void> {
      const { target } = input;
      const note = async (text: string) => {
        if (
          target.kind === "card" &&
          (await noteOnCard(
            async (ownerSub) =>
              (await cards.openCardsOf(ownerSub)).find(
                (card) => card.id === target.cardId,
              ),
            input.slackUserId,
            input.teamId,
            text,
          ))
        )
          return;
        await input
          .reply(text)
          .catch((err: unknown) =>
            getLogger().warn(
              { code: slackErrorCode(err) },
              "owner_request.reply_failed",
            ),
          );
      };
      const resolved = await requestsOfTarget(target, input.slackUserId);
      if ("note" in resolved) {
        await note(resolved.note);
        return;
      }
      const views: Omit<OwnerRequestView, "agentName">[] = [];
      for (const id of new Set(resolved.ids)) {
        const view = await deps.ports.view(id);
        if (view) views.push(view);
      }
      const [first] = views;
      if (!first) return;
      const ownerSub = first.ownerSub;
      const mine = views.filter((view) => view.ownerSub === ownerSub);
      const clicker = await deps.clickerOf(input.slackUserId).catch(() => null);
      const refusal = await clickRefusal({
        clicker,
        ownerSub,
        agentId: first.agentId,
        teamId: input.teamId,
      });
      /* UNIT_BOUNDARY_DESCRIPTION: a refusal main gives is given here, in main's
       * words, before any email guard runs. An email pairing is otherwise
       * authorized inside the owner's lock, right before it decides, because the
       * workspace it answers in can leave the trust list, and even the card's own
       * workspace can change, while the click waits; a sign-in link is authorized
       * as before email pairings counted, once, when the click arrives. */
      const paired = clicker?.link.source === "email";
      if (refusal && (!paired || refusal.main)) {
        await note(refusal.note);
        return;
      }
      let refusedInLock: string | null = null;
      const results = await withOwnerLock(ownerSub, async () => {
        if (paired) {
          let readFailed = false;
          const current = await deps.clickerOf(input.slackUserId).catch(() => {
            readFailed = true;
            return null;
          });
          refusedInLock = await pairedClickNote({
            clicker: readFailed ? undefined : current,
            ownerSub,
            agentId: first.agentId,
            teamId: input.teamId,
            /* UNIT_BOUNDARY_DESCRIPTION: a button of the owner's own list names
             * requests of theirs alone, so it is authorized as a list action in
             * the workspace the click came from; a card's button is authorized
             * from the drawing it belongs to. */
            drawnIn: resolved.list ? input.teamId : resolved.drawnIn,
          });
          if (refusedInLock) return [];
        }
        const decided: {
          view: typeof first;
          result: DecideResult | "failed";
        }[] = [];
        for (const view of mine) {
          const verdict: DecidedAnswer | null =
            input.answer !== "dismiss"
              ? input.answer
              : view.status === "pending" && view.refusedIn === null
                ? "deny-once"
                : null;
          if (verdict === null) continue;
          decided.push({
            view,
            result: await deps.ports
              .decide({
                requestId: view.id,
                answer: verdict,
                ownerSub,
                slackUserId: input.slackUserId,
                teamId: input.teamId,
              })
              .catch((err: unknown) => {
                getLogger().warn(
                  { approvalId: view.id, code: slackErrorCode(err) },
                  "owner_request.decide_failed",
                );
                return "failed" as const;
              }),
          });
        }
        if (input.answer === "dismiss" && first.host !== null)
          await cards.dismiss({
            ownerSub,
            agentId: first.agentId,
            host: first.host,
            until: new Date(Date.now() + DISMISS_DAYS * 24 * 60 * 60 * 1000),
          });
        const links = await workspaceLinks(ownerSub);
        const replied = new Set<string>();
        for (const view of mine) {
          const fresh = (await deps.ports.view(view.id)) ?? view;
          const applied = decided.some(
            (d) => d.view.id === view.id && d.result === "applied",
          );
          if (input.answer === "dismiss" || applied) {
            await settleItems(
              fresh,
              input.answer === "dismiss" ? "dismissed" : "answered",
              replied,
            );
            continue;
          }
          for (const card of await cards.cardsOfRequest(view.id)) {
            const item = (await cards.items(card.id)).find(
              (it) => it.requestId === view.id,
            );
            const link = await drawingLinkFor(card, links);
            if (item && !FINAL_STATES.has(item.state) && link && card.messageTs)
              await show(card, link, false);
          }
        }
        return decided.map((d) => d.result);
      });
      if (refusedInLock) {
        await (paired
          ? input.reply(refusedInLock).catch(() => {})
          : note(refusedInLock));
        return;
      }
      if (results.includes("conflict"))
        await note(
          "A rule for this host already says the opposite. Change it in the agent's network settings in the app.",
        );
      else if (results.includes("failed"))
        await note("That didn't work. Try again.");
      else if (
        results.length > 0 &&
        results.every((result) => result === "not-actionable")
      )
        await note("Already answered.");
      getLogger().info(
        {
          approvalIds: mine.map((view) => view.id),
          answer: input.answer,
          applied: results.filter((result) => result === "applied").length,
          notActionable: results.filter((result) => result === "not-actionable")
            .length,
          conflicts: results.filter((result) => result === "conflict").length,
          failed: results.filter((result) => result === "failed").length,
          teamId: input.teamId,
        },
        "owner_request.answered",
      );
    },

    async settle(approvalId: string): Promise<void> {
      const view = await deps.ports.view(approvalId);
      if (!view || view.status === "pending") return;
      await withOwnerLock(view.ownerSub, () =>
        settleItems(view, "settled"),
      ).catch((err: unknown) =>
        getLogger().warn(
          { approvalId, code: slackErrorCode(err) },
          "owner_request.settle_failed",
        ),
      );
    },

    // UNIT_BOUNDARY_DESCRIPTION: closes the open cards of a deleted agent before their records go: each card that has a post, in every workspace, is edited once to say that the agent was deleted and that nothing waits there any more, with no buttons, and the line in each thread of a turn card says that the wait ended, under the owner's lock. It reads no request, because the agent's approvals may already be gone, and it names the agent as the card last drew it. A failed edit is logged and the card closes anyway.
    async agentDeleted(agentId: string): Promise<void> {
      const gw = await deps.gateway();
      for (const card of await cards.openCardsOfAgent(agentId))
        await withOwnerLock(card.ownerSub, async () => {
          if (gw && card.dmChannel && card.messageTs)
            await gw
              .updateMessage({
                channel: card.dmChannel,
                ts: card.messageTs,
                ...deletedAgentCard(
                  card.agentName ?? (await deps.agentName(card.agentId)),
                ),
                metadata: cardMetadata(card.id),
                teamId: card.teamId,
              })
              .catch((err: unknown) =>
                getLogger().warn(
                  { card: card.id, agentId, code: slackErrorCode(err) },
                  "owner_request.deleted_edit_failed",
                ),
              );
          for (const thread of card.threads) {
            if (!gw || !thread.lineTs) continue;
            await gw
              .updateMessage({
                channel: thread.channelId,
                ts: thread.lineTs,
                ...threadLine({
                  agentName: card.agentName ?? card.agentId,
                  ownerName: null,
                  state: { kind: "ended" },
                  release: {
                    teamId: thread.teamId,
                    channelId: thread.channelId,
                    threadTs: thread.threadTs,
                  },
                }),
                metadata: cardMetadata(card.id),
                teamId: thread.teamId,
              })
              .catch((err: unknown) =>
                getLogger().warn(
                  { card: card.id, agentId, code: slackErrorCode(err) },
                  "owner_request.deleted_line_failed",
                ),
              );
          }
          await cards.close(card.id);
        }).catch((err: unknown) =>
          getLogger().warn(
            { card: card.id, agentId, code: slackErrorCode(err) },
            "owner_request.agent_deleted_failed",
          ),
        );
    },

    async unlinked(input: { ownerSub: string; teamId: string }): Promise<void> {
      await withOwnerLock(input.ownerSub, async () => {
        for (const card of await cards.openCardsInTeam(
          input.ownerSub,
          input.teamId,
        ))
          await closeCard(card, "unlinked");
      });
    },

    list(ownerSub: string) {
      return listMessage(ownerSub);
    },

    // UNIT_BOUNDARY_DESCRIPTION: turns owner requests in Slack off for the owner, through the owner's own feature switch: no new card goes out, and a new Slack-turn request is refused at once, because the owner's reach reads as off. A card whose request still waits stays until the request settles, so a held turn keeps its card; every other open card closes at once, and the sweep closes the rest once they stop waiting.
    async cardsOff(ownerSub: string): Promise<void> {
      await deps.optIn.set(ownerSub, false);
      const counts = await withOwnerLock(ownerSub, async () => {
        let closed = 0;
        let kept = 0;
        for (const card of await cards.openCardsOf(ownerSub)) {
          if (await cardWaits(card)) {
            kept++;
            continue;
          }
          await closeCard(card, "cards-off");
          closed++;
        }
        return { closed, kept };
      });
      getLogger().info({ ownerSub, ...counts }, "owner_request.cards_off");
    },

    async cardsOn(ownerSub: string): Promise<void> {
      await deps.optIn.set(ownerSub, true);
      getLogger().info({ ownerSub }, "owner_request.cards_on");
    },

    async sweep(): Promise<void> {
      if (sweeping) return;
      sweeping = true;
      try {
        await cards.deleteEndedDismissals();
        for (const card of await cards.openCards(500))
          await withOwnerLock(card.ownerSub, () => sweepCard(card)).catch(
            (err: unknown) =>
              getLogger().warn(
                { card: card.id, code: slackErrorCode(err) },
                "owner_request.sweep_card_failed",
              ),
          );
        const since = new Date(Date.now() - deps.holdWindowMs - 60_000);
        const ownerSubs = await cards.ownersWhoGetCards();
        const excluding =
          ownerSubs.length > 0 ? await cards.placedSince(since) : [];
        for (const id of await deps.ports.waiting({
          since,
          limit: 200,
          ownerSubs,
          excluding,
        })) {
          if ((await cards.cardsOfRequest(id)).length > 0) continue;
          const view = await deps.ports.view(id);
          if (!view) continue;
          if (
            view.route === "background" &&
            (Date.now() - Date.parse(view.createdAt) < BACKGROUND_DELAY_MS ||
              (await deps.ownerActive(view.ownerSub).catch(() => false)))
          )
            continue;
          await api.place(id);
        }
        if (deps.questions)
          for (const runId of await deps.questions.open(200)) {
            if ((await cards.cardsOfRequest(runId)).length > 0) continue;
            const q = await questionViewOf(runId);
            if (!q || Date.now() - Date.parse(q.askedAt) < BACKGROUND_DELAY_MS)
              continue;
            await api.placeQuestion(runId);
          }
      } finally {
        sweeping = false;
      }
    },

    async placeQuestion(runId: string): Promise<{ placed: number }> {
      const q = await questionViewOf(runId);
      if (!q || q.status !== "asking") return { placed: 0 };
      if ((await cards.cardsOfRequest(runId)).length > 0) return { placed: 0 };
      if (await deps.ownerActive(q.ownerSub).catch(() => false))
        return { placed: 0 };
      if (
        (await deps.reachOf(q.driverAgentId).catch(() => "unlinked")) !== "ok"
      )
        return { placed: 0 };
      let placed = 0;
      for (const link of await workspaceLinks(q.ownerSub)) {
        const done = await withOwnerLock(q.ownerSub, () =>
          placeQuestionOn(q, link),
        ).catch((err: unknown) => {
          getLogger().warn(
            { runId, code: slackErrorCode(err) },
            "owner_request.question_place_failed",
          );
          return false;
        });
        if (done) placed++;
      }
      return { placed };
    },

    async settleQuestion(runId: string): Promise<void> {
      const q = await questionViewOf(runId);
      if (!q || q.status === "asking") return;
      await withOwnerLock(q.ownerSub, () =>
        settleQuestionItems(q, "settled"),
      ).catch((err: unknown) =>
        getLogger().warn(
          { runId, code: slackErrorCode(err) },
          "owner_request.question_settle_failed",
        ),
      );
    },

    async answerQuestion(input: {
      runId: string;
      fields: unknown;
      slackUserId: string;
      teamId: SlackWorkspace;
      inList: boolean;
      reply: SlackPrivateReply;
    }): Promise<void> {
      if (!deps.questions) return;
      const ports = deps.questions;
      const q = await questionViewOf(input.runId);
      if (!q) return;
      const note = async (text: string) => {
        if (
          !input.inList &&
          (await noteOnCard(
            async (ownerSub) =>
              (await cards.cardsOfRequest(input.runId)).find(
                (card) =>
                  card.kind === "question" &&
                  card.teamId === input.teamId &&
                  card.ownerSub === ownerSub,
              ),
            input.slackUserId,
            input.teamId,
            text,
          ))
        )
          return;
        await input
          .reply(text)
          .catch((err: unknown) =>
            getLogger().warn(
              { runId: input.runId, code: slackErrorCode(err) },
              "owner_request.reply_failed",
            ),
          );
      };
      const answered = input.inList
        ? null
        : { teamId: input.teamId, text: "Already answered." };
      const clicker = await deps.clickerOf(input.slackUserId).catch(() => null);
      const refusal = await clickRefusal({
        clicker,
        ownerSub: q.ownerSub,
        agentId: q.driverAgentId,
        teamId: input.teamId,
      });
      /* UNIT_BOUNDARY_DESCRIPTION: a refusal main gives is given here, in main's
       * words, before any email guard runs. An email pairing is otherwise
       * authorized inside the owner's lock, right before it decides, because the
       * workspace it answers in, and even the card's own workspace, can change
       * while the click waits; a sign-in link is authorized as before email
       * pairings counted, once, when the click arrives. */
      const paired = clicker?.link.source === "email";
      if (refusal && (!paired || refusal.main)) {
        await (paired
          ? input.reply(refusal.note).catch(() => {})
          : note(refusal.note));
        return;
      }
      if (!paired && q.status !== "asking") {
        let noted = false;
        try {
          noted = await withOwnerLock(q.ownerSub, () =>
            settleQuestionItems(q, "settled", answered),
          );
        } finally {
          if (!noted) await note("Already answered.");
        }
        return;
      }
      const parsed = answerFromFields(input.fields, q.options, input.runId);
      if ("hint" in parsed) {
        await note(parsed.hint);
        return;
      }
      const outcome = await withOwnerLock(q.ownerSub, async () => {
        if (paired) {
          let readFailed = false;
          const current = await deps.clickerOf(input.slackUserId).catch(() => {
            readFailed = true;
            return null;
          });
          const cardsOfRun = await cards
            .cardsOfRequest(input.runId)
            .catch(() => []);
          /* UNIT_BOUNDARY_DESCRIPTION: an email decision counts only when a
           * question card of this run was drawn in the click's workspace, the
           * workspace the click came from and the link that answers now agree, and
           * the list is owner-wide; a read that fails refuses, because an
           * inconclusive read must not grant a decision. */
          const refused = await pairedClickNote({
            clicker: readFailed ? undefined : current,
            ownerSub: q.ownerSub,
            agentId: q.driverAgentId,
            teamId: input.teamId,
            drawnIn:
              readFailed || input.inList
                ? input.inList
                  ? input.teamId
                  : undefined
                : (cardsOfRun.find(
                    (card) =>
                      card.kind === "question" &&
                      card.teamId === input.teamId &&
                      card.messageTs !== null,
                  )?.teamId ?? undefined),
          });
          if (refused) return { kind: "refused" as const, note: refused };
        }
        if (q.status !== "asking")
          return {
            kind: "settled" as const,
            settled: await settleQuestionItems(q, "settled", answered),
          };
        const result = await ports.answer({
          runId: input.runId,
          text: parsed.text,
          ownerSub: q.ownerSub,
        });
        const fresh = await questionViewOf(input.runId);
        const noted =
          fresh && fresh.status !== "asking"
            ? await settleQuestionItems(
                fresh,
                result === "applied" ? "answered" : "settled",
                result === "not-actionable" ? answered : null,
              )
            : false;
        return { kind: "answered" as const, result, noted };
      });
      if (outcome.kind === "refused") {
        await (paired
          ? input.reply(outcome.note).catch(() => {})
          : note(outcome.note));
        return;
      }
      if (outcome.kind === "settled") {
        if (!outcome.settled) await note("Already answered.");
        return;
      }
      const { result, noted } = outcome;
      if (result === "not-actionable" && !noted)
        await note("Already answered.");
      getLogger().info(
        { runId: input.runId, result, teamId: input.teamId },
        "owner_request.question_answered",
      );
    },

    async released(input: {
      agentId: string;
      ownerSub: string;
      channelId: string;
      threadTs: string;
      askers: string[];
    }): Promise<void> {
      await withOwnerLock(input.ownerSub, async () => {
        for (const card of await cards.findOpenCards({
          ownerSub: input.ownerSub,
          agentId: input.agentId,
          kind: "turn",
        })) {
          const thread = card.threads.find(
            (t) =>
              t.channelId === input.channelId && t.threadTs === input.threadTs,
          );
          if (!thread) continue;
          thread.releasedAt = new Date().toISOString();
          thread.askers = [...new Set([...thread.askers, ...input.askers])];
          await cards.setThreads(card.id, card.threads);
          const link = await drawingLinkFor(
            card,
            await workspaceLinks(input.ownerSub),
          );
          if (link && card.messageTs) await show(card, link, false);
          await refreshLines(card);
        }
      });
    },

    // UNIT_BOUNDARY_DESCRIPTION: records that a person pressed Stop on the agent's turn in a thread: on each open turn card of the agent that names the thread, every request the thread holds is stopped there, so a later allow of one posts no reply there, because the person ended that work. The approval of a request sent again keeps its first time, so the record names the requests, not the time of the press.
    async stopped(input: {
      agentId: string;
      ownerSub: string;
      teamId: string;
      channelId: string;
      threadTs: string;
    }): Promise<void> {
      await withOwnerLock(input.ownerSub, async () => {
        for (const card of await cards.findOpenCards({
          ownerSub: input.ownerSub,
          agentId: input.agentId,
          kind: "turn",
        })) {
          const thread = card.threads.find((t) => sameThread(t, input));
          if (!thread) continue;
          const held =
            thread.requestIds ??
            (await cards.items(card.id)).map((item) => item.requestId);
          thread.stoppedIds = [
            ...new Set([...(thread.stoppedIds ?? []), ...held]),
          ];
          await cards.setThreads(card.id, card.threads);
        }
      });
    },

    // UNIT_BOUNDARY_DESCRIPTION: draws the thread lines of every open turn card again, once, when this process starts to serve Slack as the channels leader, and closes the cards an operator's trust change left behind. It runs no turn yet, so each line moves to its closed state: that the agent went on without the step while a request is pending, or how the requests ended.
    async leaderStarted(): Promise<void> {
      await redrawLines(() => true);
      await api
        .closeUntrustedCards()
        .catch((err: unknown) =>
          getLogger().warn(
            { code: slackErrorCode(err) },
            "owner_request.untrusted_close_failed",
          ),
        );
    },

    /* UNIT_BOUNDARY_DESCRIPTION: closes, once when this process starts as the
     * channels leader, the approval cards whose DM belongs to an email pairing in
     * a workspace the operator no longer trusts: each post is redacted in place
     * to one neutral line and its card closed, while the approvals themselves
     * stay pending for the owner in the app, so nothing is denied. A workspace
     * leaves the trust list in Helm, which this process reads at boot, so a
     * restart is what runs this. */
    async closeUntrustedCards(): Promise<number> {
      const gw = await deps.gateway();
      let closed = 0;
      let failed = 0;
      let afterId: string | null = null;
      /* UNIT_BOUNDARY_DESCRIPTION: every candidate of this pass is read in pages
       * by the card's immutable id, so no unrelated card hides one and no card is
       * visited twice; a leadership handoff stops the pass before it writes. */
      while (await deps.serving()) {
        const page = await cards.emailPairingCardsInUntrustedTeams({
          trustedWorkspaces: deps.trustedWorkspaces,
          afterId,
          limit: UNTRUSTED_CARDS_PAGE,
        });
        if (page.length === 0) break;
        for (const card of page) {
          afterId = card.id;
          if (!(await deps.serving())) break;
          const [ownerLinks, links] = await Promise.all([
            deps.slackLinksOf(card.ownerSub).catch(() => null),
            workspaceLinks(card.ownerSub),
          ]);
          const paired =
            ownerLinks?.filter(
              (link) => link.source === "email" && link.teamId === card.teamId,
            ) ?? null;
          /* UNIT_BOUNDARY_DESCRIPTION: only a card whose post sits in an email
           * pairing's own DM is in scope, so an owner's sign-in DM is never
           * touched; a read that failed is retried by the next boot. */
          if (paired === null || links === undefined) {
            failed++;
            continue;
          }
          if (paired.length === 0 || card.dmChannel === null) continue;
          let matched = false;
          for (const link of paired) {
            if (!(await deps.serving())) break;
            const dm = gw
              ? await gw
                  .openDirectMessage(link.externalUserId, card.teamId)
                  .catch(() => null)
              : null;
            if (dm === null) continue;
            if (dm === card.dmChannel) matched = true;
          }
          if (!gw) {
            failed++;
            continue;
          }
          if (!matched) continue;
          const retired = await withOwnerLock(card.ownerSub, async () => {
            if (!(await deps.serving())) return null;
            const fresh = await cards.cardById(card.id).catch(() => null);
            if (
              !fresh ||
              fresh.closedAt !== null ||
              fresh.messageTs === null ||
              fresh.dmChannel === null ||
              fresh.dmChannel !== card.dmChannel ||
              fresh.teamId !== card.teamId
            )
              return null;
            const shown = await gw
              .updateMessage({
                channel: fresh.dmChannel,
                ts: fresh.messageTs,
                ...retiredCard(),
                metadata: cardMetadata(fresh.id),
                teamId: fresh.teamId,
              })
              .then(
                () => true,
                (err: unknown) => {
                  /* UNIT_BOUNDARY_DESCRIPTION: only Slack's own
                   * `message_not_found` says the post is gone; an inaccessible
                   * channel or any other error keeps the coordinates, so the next
                   * boot retries the redaction of a post that may still show. */
                  const gone = slackErrorCode(err) === "message_not_found";
                  getLogger().warn(
                    { card: fresh.id, gone, code: slackErrorCode(err) },
                    "owner_request.untrusted_card_close_failed",
                  );
                  return gone;
                },
              );
            if (!shown) return null;
            await cards.detachPost(fresh.id, fresh.messageTs);
            return fresh.messageTs;
          }).catch(() => null);
          if (retired === null) failed++;
          else closed++;
        }
        if (page.length < UNTRUSTED_CARDS_PAGE) break;
      }
      getLogger().info(
        { closed, failed },
        "owner_request.untrusted_cards_closed",
      );
      return closed;
    },

    // UNIT_BOUNDARY_DESCRIPTION: draws the line of one thread again after a "Don't wait" press that found no running turn there, as after the turn ended or another process took over Slack, so the line no longer offers the button.
    async threadIdle(thread: {
      teamId: string;
      channelId: string;
      threadTs: string;
    }): Promise<void> {
      await redrawLines((held) => sameThread(held, thread));
    },

    // UNIT_BOUNDARY_DESCRIPTION: draws the lines of the agent's open turn cards that hold a thread again once an addressed turn in that thread ended, so its line stops saying that the agent asked as soon as the turn is over, not at the card's next change.
    async turnEnded(input: {
      agentId: string;
      ownerSub: string;
      teamId: string;
      channelId: string;
      threadTs: string;
    }): Promise<void> {
      await withOwnerLock(input.ownerSub, async () => {
        for (const card of await cards.findOpenCards({
          ownerSub: input.ownerSub,
          agentId: input.agentId,
          kind: "turn",
        }))
          if (
            card.threads.some(
              (thread) => thread.lineTs && sameThread(thread, input),
            )
          )
            await refreshLines(card);
      });
    },
  };
  return api;
}

export type SlackOwnerRequests = ReturnType<typeof createSlackOwnerRequests>;
