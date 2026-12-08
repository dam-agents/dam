import { describe, it, expect } from "vitest";
import { configureLogger } from "../../core/logger.js";
import { linkAnswersApprovals } from "../../modules/channels/domain/slack-approval-link.js";
import {
  answerOfAction,
  buttonTargetOfValue,
  type OwnerCardThread,
} from "../../modules/channels/domain/owner-request-cards.js";
import { createFakeSlackGateway } from "../../modules/channels/infrastructure/fake-slack-gateway.js";
import {
  OWNER_QUESTION_TEXT_ACTION,
  OWNER_QUESTION_TEXT_BLOCK,
} from "../../modules/channels/domain/owner-question-card.js";
import { slackWorkerHarness } from "../helpers/slack-worker.js";
import type {
  OwnerCard,
  OwnerCardItem,
  OwnerRequestCardsRepository,
} from "../../modules/channels/infrastructure/owner-request-cards-repository.js";
import {
  createSlackOwnerRequests,
  type LinkAnswer,
  type OwnerRequestPortsForSlack,
  type SlackLink,
} from "../../modules/channels/infrastructure/slack-owner-requests.js";
import type { OwnerRequestView } from "../../modules/channels/domain/owner-request-cards.js";

/**
 * TEST_OVERVIEW: A request card that a Slack DM of an owner's receives, and the
 * click that answers it. The card goes only to a link that may answer approvals
 * in that workspace, a click answers only from the workspace the card was
 * posted to, and a post whose DM no longer belongs to a link that may answer is
 * redacted instead of carrying new request details. Nothing decides when the
 * click is refused.
 */

configureLogger({ level: "error", write: () => {} });

const OWNER = "kc|owner-1";
const TEAM = "T1";
const OTHER = "T2";
const APPROVAL = "req-1";
const QUESTION = "run-1";
const BRAND = "acme";

interface Link extends SlackLink {
  keycloakSub: string;
}

/* UNIT_BOUNDARY_DESCRIPTION: the cards the module writes, held the way the real
 * repository serves them: every call hands back a detached copy, so a stale copy
 * cannot pass for the row another task wrote in the meantime. */
function cardMemory(audience: string[] = []): OwnerRequestCardsRepository & {
  all(): OwnerCard[];
  itemsOf(cardId: string): OwnerCardItem[];
} {
  const rows = new Map<string, OwnerCard>();
  const items = new Map<string, OwnerCardItem[]>();
  let seq = 0;
  const snapshot = (card: OwnerCard): OwnerCard => ({
    ...card,
    threads: card.threads.map((thread) => ({ ...thread })),
  });
  const open = (card: OwnerCard) => card.closedAt === null;
  const same = (
    a: Pick<OwnerCard, "ownerSub" | "agentId" | "teamId" | "kind">,
    b: Pick<OwnerCard, "ownerSub" | "agentId" | "teamId" | "kind">,
  ) =>
    a.ownerSub === b.ownerSub &&
    a.agentId === b.agentId &&
    a.teamId === b.teamId &&
    a.kind === b.kind;
  const make = (input: {
    ownerSub: string;
    agentId: string;
    teamId: string;
    kind: OwnerCard["kind"];
  }): OwnerCard => {
    const card: OwnerCard = {
      id: `card-${++seq}`,
      ownerSub: input.ownerSub,
      agentId: input.agentId,
      teamId: input.teamId,
      kind: input.kind,
      dmChannel: null,
      messageTs: null,
      postedAt: null,
      recipientUserId: null,
      closedAt: null,
      threads: [] as OwnerCardThread[],
      agentName: null,
      lastChange: new Date(),
      createdAt: new Date(),
      sealedAt: null,
    };
    rows.set(card.id, card);
    items.set(card.id, []);
    return snapshot(card);
  };
  const api: OwnerRequestCardsRepository = {
    async openCard(input) {
      const found = [...rows.values()].find(
        (card) => open(card) && card.sealedAt === null && same(card, input),
      );
      return found ? snapshot(found) : make(input);
    },
    async createCard(input) {
      return make(input);
    },
    async findOpenCards(input) {
      return [...rows.values()]
        .filter(
          (card) =>
            card.ownerSub === input.ownerSub &&
            card.agentId === input.agentId &&
            card.kind === input.kind &&
            open(card),
        )
        .map(snapshot);
    },
    async cardsOfRequest(requestId) {
      return [...rows.values()]
        .filter((card) =>
          (items.get(card.id) ?? []).some((it) => it.requestId === requestId),
        )
        .map(snapshot);
    },
    async items(cardId) {
      return (items.get(cardId) ?? []).map((item) => ({ ...item }));
    },
    async addItem(cardId, item) {
      const list = items.get(cardId) ?? [];
      if (list.some((it) => it.requestId === item.requestId)) return false;
      list.push({ ...item, cardId, state: "waiting" });
      items.set(cardId, list);
      return true;
    },
    async removeItem(cardId, requestId) {
      const list = items.get(cardId) ?? [];
      const left = list.filter((it) => it.requestId !== requestId);
      items.set(cardId, left);
      return left.length !== list.length;
    },
    async setPosted(cardId, posted) {
      Object.assign(rows.get(cardId)!, posted);
    },
    async clearPost(cardId, messageTs) {
      const card = rows.get(cardId)!;
      if (card.messageTs !== messageTs) return;
      Object.assign(card, {
        dmChannel: null,
        messageTs: null,
        postedAt: null,
        recipientUserId: null,
      });
    },
    async setThreads(cardId, threads) {
      rows.get(cardId)!.threads = threads.map((thread) => ({ ...thread }));
    },
    async setDrawn(cardId, drawn) {
      Object.assign(rows.get(cardId)!, drawn);
    },
    async buttonRequests(input) {
      const card = rows.get(input.cardId);
      if (!card || card.teamId !== input.teamId) return null;
      const buttons = (
        card as OwnerCard & { buttons?: Record<string, string[]> }
      ).buttons;
      return buttons?.[input.key] ?? null;
    },
    async openCardsOfAgent(agentId) {
      return [...rows.values()]
        .filter((card) => card.agentId === agentId && open(card))
        .map(snapshot);
    },
    async saveListButtons() {},
    async listButtonRequests() {
      return null;
    },
    async touch(cardId) {
      rows.get(cardId)!.lastChange = new Date();
    },
    async setItemState(cardId, requestId, state) {
      const item = (items.get(cardId) ?? []).find(
        (it) => it.requestId === requestId,
      );
      if (item) item.state = state;
    },
    async dismiss() {},
    async dismissed() {
      return false;
    },
    async seal(cardId) {
      rows.get(cardId)!.sealedAt = new Date();
    },
    async close(cardId) {
      rows.get(cardId)!.closedAt = new Date();
    },
    async openCards(limit) {
      return [...rows.values()].filter(open).slice(0, limit).map(snapshot);
    },
    async openCardsInTeam(ownerSub, teamId) {
      return [...rows.values()]
        .filter(
          (card) =>
            card.ownerSub === ownerSub && card.teamId === teamId && open(card),
        )
        .map(snapshot);
    },
    async cardById(cardId) {
      const card = rows.get(cardId);
      return card ? snapshot(card) : null;
    },
    async openCardsOf(ownerSub) {
      return [...rows.values()]
        .filter((card) => card.ownerSub === ownerSub && open(card))
        .map(snapshot);
    },
    async deleteEndedDismissals() {
      return 0;
    },
    async hostsBlockedSince() {
      return 0;
    },
    async listAgentIds() {
      return [];
    },
    async deleteForAgent() {},
    async ownersWhoGetCards() {
      return [...audience];
    },
    async placedSince() {
      return [];
    },
  };
  return Object.assign(api, {
    all: () => [...rows.values()].map(snapshot),
    itemsOf: (cardId: string) =>
      (items.get(cardId) ?? []).map((i) => ({ ...i })),
  });
}

function harness(opts: {
  links: Link[];
  trusted: readonly string[];
  on?: boolean;
  denyAfter?: number;
  questions?: boolean;
  audience?: string[];
  view?: Partial<CardView>;
}) {
  const gateway = createFakeSlackGateway();
  const posted: { channel: string; text: string; blocks?: unknown[] }[] = [];
  const gw = gateway as typeof gateway & {
    failUpdates(code: string): void;
    allowUpdates(): void;
  };
  const updateFailure = { code: null as string | null };
  const update = gw.updateMessage.bind(gw);
  gw.updateMessage = async (args) => {
    if (updateFailure.code) throw new Error(updateFailure.code);
    return update(args);
  };
  gw.failUpdates = (code: string) => {
    updateFailure.code = code;
  };
  gw.allowUpdates = () => {
    updateFailure.code = null;
  };
  const post = gw.postMessage.bind(gw);
  gw.postMessage = async (args) => {
    posted.push({
      channel: args.channel,
      text: args.text,
      ...(args.blocks ? { blocks: args.blocks } : {}),
    });
    return post(args);
  };
  const cards = cardMemory(opts.audience);
  const decided: {
    requestId: string;
    answer: string;
    ownerSub: string;
    slackUserId: string;
    teamId: string;
  }[] = [];
  const notes: string[] = [];
  const state = {
    links: opts.links,
    trusted: [...opts.trusted],
    on: opts.on ?? true,
  };
  const view = baseView(opts.view);
  const ports = fakePorts(cards, view, decided);
  const answered: string[] = [];
  const questions = {
    view: async (runId: string) =>
      runId === QUESTION
        ? {
            runId: QUESTION,
            invocationId: "inv-1",
            label: null,
            driverAgentId: "agent-1",
            ownerSub: OWNER,
            question: "Ship it?",
            options: ["Yes", "No"],
            defaultOption: "No",
            askedAt: new Date(Date.now() - 300_000).toISOString(),
            answerBy: new Date(Date.now() + 600_000).toISOString(),
            status: "asking" as const,
            answer: null,
          }
        : null,
    open: async () => [QUESTION],
    waitingFor: async () => [QUESTION],
    answer: async (input: { text: string }) => {
      answered.push(input.text);
      return "applied" as const;
    },
  };
  const gateCalls = { count: 0 };
  const gate = async (
    _ownerSub: string,
    link: SlackLink,
    workspace: string,
  ): Promise<LinkAnswer> => {
    if (link.source === "oauth") return "answers";
    gateCalls.count++;
    if (opts.denyAfter !== undefined && gateCalls.count > opts.denyAfter)
      return "off";
    if (!state.on) return "off";
    return linkAnswersApprovals(link, workspace, state.trusted)
      ? "answers"
      : "untrusted";
  };
  const requests = createSlackOwnerRequests({
    ports,
    gateway: async () => gw,
    slackLinksOf: async () => state.links,
    linkAnswer: gate,
    workspaces: async () => [TEAM],
    hasScope: async () => true,
    reachOf: async () => "ok",
    optIn: {
      mode: "user",
      isOn: async () => state.on,
      set: async (_ownerSub, on) => {
        state.on = on;
      },
    },
    agentName: async () => "Helper",
    ownerName: async () => "Ada",
    addressedTurns: () => [],
    ownerSentBy: async () => true,
    clickerOf: async (slackUserId) => {
      const link = state.links.find((l) => l.externalUserId === slackUserId);
      return link ? { sub: link.keycloakSub, link } : null;
    },
    ephemeral: async (_channel, user, _threadTs, text) => {
      notes.push(`${user}: ${text}`);
    },
    userName: async () => null,
    holdWindowMs: 30 * 60 * 1000,
    ownerActive: async () => false,
    ...(opts.questions ? { questions } : {}),
    networkSettingsUrl: () => "http://ui/network",
    appUrl: "http://ui/",
    commandName: BRAND,
  });
  return {
    gw,
    cards,
    requests,
    decided,
    notes,
    state,
    view,
    posted,
    answered,
  };
}

type CardView = Omit<OwnerRequestView, "agentName">;

function fakePorts(
  cards: OwnerRequestCardsRepository,
  view: CardView,
  decided: {
    requestId: string;
    answer: string;
    ownerSub: string;
    slackUserId: string;
    teamId: string;
  }[],
): OwnerRequestPortsForSlack {
  return {
    cards,
    view: async (id) => (id === view.id ? view : null),
    refuseUnreachable: async () => false,
    anyoneWaits: async () => true,
    waiting: async (input) =>
      input.ownerSubs.includes(view.ownerSub) ? [view.id] : [],
    waitingFor: async () => [view.id],
    releaseTurnWaits: async () => {},
    decide: async (input) => {
      decided.push({ ...input });
      return "applied";
    },
  };
}

function baseView(over: Partial<CardView> = {}): CardView {
  const view = {
    id: APPROVAL,
    kind: "ext_authz",
    status: "pending" as const,
    agentId: "agent-1",
    ownerSub: OWNER,
    route: "background" as const,
    summary: "GET api.example.com/orders",
    host: "api.example.com",
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 600_000).toISOString(),
    resolvedAt: null,
    verdict: null,
    decidedBy: null,
    call: null,
    network: {
      method: "GET",
      host: "api.example.com",
      port: 443,
      path: "/orders",
      query: null,
    },
    search: null,
    from: null,
    refusedIn: null,
    timesToday: 1,
    restart: { path: false, host: false },
    cardAgentId: "agent-1",
    launch: null,
    ...over,
  };
  return view as unknown as CardView;
}

const EMAIL: Link = {
  externalUserId: "U-EMAIL",
  teamId: TEAM,
  source: "email",
  keycloakSub: OWNER,
};

const SIGNED: Link = {
  externalUserId: "U-SIGNED",
  teamId: TEAM,
  source: "oauth",
  keycloakSub: OWNER,
};

interface Button {
  actionId: string;
  value: string;
}

function buttonsOf(posted: { blocks?: unknown[] }[]): Button[] {
  const blocks = posted.at(-1)?.blocks ?? [];
  return blocks.flatMap((block) => {
    const b = block as {
      type?: string;
      elements?: { action_id?: string; value?: string }[];
    };
    return b.type === "actions"
      ? (b.elements ?? []).flatMap((element) =>
          element.action_id && element.value
            ? [{ actionId: element.action_id, value: element.value }]
            : [],
        )
      : [];
  });
}

async function click(
  h: ReturnType<typeof harness>,
  button: Button,
  opts: { userId?: string; teamId?: string } = {},
) {
  const answer = answerOfAction(button.actionId);
  const target = buttonTargetOfValue(button.value);
  if (!answer || !target) throw new Error("not an answer button");
  await h.requests.answer({
    target,
    answer,
    slackUserId: opts.userId ?? EMAIL.externalUserId,
    teamId: opts.teamId ?? TEAM,
    reply: async (text) => {
      h.notes.push(text);
    },
  });
}

describe("owner request cards and the click that answers them", () => {
  /**
   * TEST_SCENARIO: An owner whose DM the Bridge paird by email in a trusted
   * workspace gets the card there, and its button answers the request.
   */
  it("posts to an email DM that may answer and answers on its click", async () => {
    const h = harness({ links: [EMAIL], trusted: [TEAM] });
    expect(await h.requests.place(APPROVAL)).toEqual({ placed: 1 });
    expect(h.gw.readDirectMessageOpens()).toEqual([EMAIL.externalUserId]);
    const [card] = h.cards.all();
    expect(card?.dmChannel).toBe(`D-${EMAIL.externalUserId}`);
    expect(card?.recipientUserId).toBe(EMAIL.externalUserId);
    const approve = buttonsOf(h.posted).find((b) =>
      b.actionId.includes("approve"),
    );
    if (!approve) throw new Error("no approve button");
    await click(h, approve);
    expect(h.decided).toHaveLength(1);
    expect(h.decided[0]).toMatchObject({
      requestId: APPROVAL,
      ownerSub: OWNER,
      teamId: TEAM,
    });
    expect(h.notes).toEqual([]);
  });

  /**
   * TEST_SCENARIO: The same button in another workspace answers nothing, even
   * when that workspace is the trusted one: a card's drawing counts only in the
   * workspace it was posted to, and nothing of the request reaches the second
   * workspace.
   */
  it("refuses the card button in another workspace", async () => {
    const h = harness({ links: [EMAIL], trusted: [TEAM, OTHER] });
    await h.requests.place(APPROVAL);
    const approve = buttonsOf(h.posted).find((b) =>
      b.actionId.includes("approve"),
    );
    if (!approve) throw new Error("no approve button");
    await click(h, approve, { teamId: OTHER });
    expect(h.decided).toEqual([]);
    expect(h.posted.map((post) => post.channel)).toEqual([
      `D-${EMAIL.externalUserId}`,
    ]);
    expect(h.gw.readUpdates()).toEqual([]);
    expect(h.notes).toEqual([
      "This card changed after it was drawn, so this button no longer knows its requests. Use the card as it is now, or answer in the app.",
    ]);
  });

  /**
   * TEST_SCENARIO: The workspace left the trust list after the card went out, so
   * a click that follows is refused with the reason and decides nothing: the
   * click is authorized right before it decides, not when it arrives.
   */
  it("refuses a click once the workspace is no longer trusted", async () => {
    const h = harness({ links: [EMAIL], trusted: [TEAM] });
    await h.requests.place(APPROVAL);
    const approve = buttonsOf(h.posted).find((b) =>
      b.actionId.includes("approve"),
    );
    if (!approve) throw new Error("no approve button");
    h.state.trusted.length = 0;
    await click(h, approve);
    expect(h.decided).toEqual([]);
    expect(h.notes).toEqual([
      `Run /${BRAND} login once: your Slack account here was linked by email, and that link does not verify this account in this workspace, so your answers here do not count until you do.`,
    ]);
  });

  /**
   * TEST_SCENARIO: The workspace left the trust list after the card went out, so
   * the next change redacts the email DM and stops there: even with a sign-in
   * link answering in that workspace, the card is not posted anywhere else.
   */
  it("redacts an email post and reposts it nowhere", async () => {
    const h = harness({ links: [EMAIL], trusted: [TEAM] });
    await h.requests.place(APPROVAL);
    expect(h.gw.readDirectMessageOpens()).toEqual([EMAIL.externalUserId]);
    h.state.links.push(SIGNED);
    h.state.trusted.length = 0;
    await h.requests.waitChanged(APPROVAL);
    const updates = h.gw.readUpdates();
    expect(updates[0]?.channel).toBe(`D-${EMAIL.externalUserId}`);
    expect(updates[0]?.text).toBe(
      "This card is out of date. Answer in the app.",
    );
    expect(h.gw.readDirectMessageOpens()).toEqual([EMAIL.externalUserId]);
    const [card] = h.cards.all();
    expect(card?.messageTs).toBeNull();
    expect(card?.recipientUserId).toBeNull();
  });

  /**
   * TEST_SCENARIO: A redaction Slack does not confirm keeps the post's
   * coordinates, so the sweep finds the exposed post again and retries instead
   * of leaving it behind unpointed-to; the retry then clears them.
   */
  it("retries a redaction Slack did not confirm", async () => {
    const h = harness({ links: [EMAIL], trusted: [TEAM] });
    await h.requests.place(APPROVAL);
    h.state.trusted.length = 0;
    h.gw.failUpdates("ratelimited");
    await h.requests.sweep();
    const [kept] = h.cards.all();
    expect(kept?.messageTs).not.toBeNull();
    expect(kept?.recipientUserId).toBe(EMAIL.externalUserId);
    h.gw.allowUpdates();
    await h.requests.sweep();
    const [after] = h.cards.all();
    expect(after?.messageTs).toBeNull();
    expect(h.gw.readUpdates().map((update) => update.text)).toContain(
      "This card is out of date. Answer in the app.",
    );
  });

  /**
   * TEST_SCENARIO: A card a sign-in link delivered keeps the path main had: it
   * records no recipient, its changes are edits of the DM it went to, and when no
   * sign-in link answers in its workspace it is left where it is rather than
   * redacted.
   */
  it("handles a sign-in card as before email pairings counted", async () => {
    const h = harness({ links: [SIGNED], trusted: [] });
    await h.requests.place(APPROVAL);
    const [posted] = h.cards.all();
    expect(posted?.recipientUserId).toBeNull();
    await h.requests.waitChanged(APPROVAL);
    expect(h.gw.readUpdates()).toHaveLength(1);
    expect(h.gw.readUpdates()[0]?.channel).toBe(`D-${SIGNED.externalUserId}`);
    h.state.links.length = 0;
    const before = h.gw.readUpdates().length;
    await h.requests.sweep();
    expect(h.gw.readUpdates()).toHaveLength(before);
    const [after] = h.cards.all();
    expect(after?.messageTs).toBe(posted?.messageTs);
    expect(after?.recipientUserId).toBeNull();
  });

  /**
   * TEST_SCENARIO: Two sign-in links in one workspace keep main's attempts: the
   * first posts, the second edits that same post instead of opening another DM.
   */
  it("keeps one attempt per sign-in link", async () => {
    const h = harness({
      links: [SIGNED, { ...SIGNED, externalUserId: "U-SIGNED-2" }],
      trusted: [],
    });
    expect(await h.requests.place(APPROVAL)).toEqual({ placed: 2 });
    expect(h.gw.readDirectMessageOpens()).toEqual([SIGNED.externalUserId]);
    expect(h.posted).toHaveLength(1);
    expect(h.gw.readUpdates()).toHaveLength(1);
  });

  /**
   * TEST_SCENARIO: The sweep reads the open card again under the owner's lock, so
   * a copy that another task posted after the sweep read it cannot make it post a
   * second card.
   */
  it("acts on the row it reads inside the lock, not the sweep's copy", async () => {
    const h = harness({ links: [EMAIL], trusted: [TEAM] });
    await h.requests.place(APPROVAL);
    const opens = h.cards.openCards.bind(h.cards);
    h.cards.openCards = async (limit) =>
      (await opens(limit)).map((card) => ({ ...card, messageTs: null }));
    await h.requests.sweep();
    expect(h.posted).toHaveLength(1);
  });

  /**
   * TEST_SCENARIO: A placement that was queued before the owner turned the
   * feature off sends nothing: the link is read again inside the owner's lock,
   * right before the Slack write.
   */
  it("sends nothing when the queued placement loses its link", async () => {
    const h = harness({ links: [EMAIL], trusted: [TEAM], denyAfter: 1 });
    expect(await h.requests.place(APPROVAL)).toEqual({ placed: 0 });
    expect(h.gw.readDirectMessageOpens()).toEqual([]);
    expect(h.gw.readOutbound()).toEqual([]);
  });

  /**
   * TEST_SCENARIO: With the feature off and only an email link, nothing may
   * reach the old post again: the card says so and the request waits in the app.
   */
  it("keeps no request details on the post once the owner turns cards off", async () => {
    const h = harness({ links: [EMAIL], trusted: [TEAM] });
    await h.requests.place(APPROVAL);
    h.state.on = false;
    await h.requests.waitChanged(APPROVAL);
    const updates = h.gw.readUpdates();
    expect(updates.at(-1)?.text).toBe(
      "This card is out of date. Answer in the app.",
    );
    expect(h.gw.readDirectMessageOpens()).toEqual([EMAIL.externalUserId]);
  });

  /**
   * TEST_SCENARIO: An untrusted or team-less email link never gets a card, and
   * a sign-in link keeps answering as it did before email pairings counted.
   */
  it("delivers only to links that may answer", async () => {
    const untrusted = harness({ links: [EMAIL], trusted: [] });
    expect(await untrusted.requests.place(APPROVAL)).toEqual({ placed: 0 });
    const legacy = harness({
      links: [{ ...EMAIL, teamId: null }],
      trusted: [TEAM],
    });
    expect(await legacy.requests.place(APPROVAL)).toEqual({ placed: 0 });
    const signed = harness({ links: [SIGNED], trusted: [] });
    expect(await signed.requests.place(APPROVAL)).toEqual({ placed: 1 });
    expect(signed.gw.readDirectMessageOpens()).toEqual([SIGNED.externalUserId]);
    const both = harness({ links: [EMAIL, SIGNED], trusted: [TEAM] });
    expect(await both.requests.place(APPROVAL)).toEqual({ placed: 1 });
    expect(both.gw.readDirectMessageOpens()).toEqual([SIGNED.externalUserId]);
  });

  /**
   * TEST_SCENARIO: The sweep is what gives an owner their first background card,
   * so an owner the sweep's audience names gets one, and an owner it leaves out
   * waits in the app.
   */
  it("places a background card for an owner the sweep names", async () => {
    const older = new Date(Date.now() - 120_000).toISOString();
    const named = harness({
      links: [EMAIL],
      trusted: [TEAM],
      audience: [OWNER],
      view: { createdAt: older },
    });
    await named.requests.sweep();
    expect(named.gw.readDirectMessageOpens()).toEqual([EMAIL.externalUserId]);
    const leftOut = harness({
      links: [EMAIL],
      trusted: [TEAM],
      view: { createdAt: older },
    });
    await leftOut.requests.sweep();
    expect(leftOut.gw.readDirectMessageOpens()).toEqual([]);
  });

  /**
   * TEST_SCENARIO: A click from someone else, or from a Slack account whose link
   * the owner removed, answers nothing: only the owner's own link answers, and
   * the note names whose card it is.
   */
  it("refuses a click from another person or an unlinked account", async () => {
    const h = harness({ links: [EMAIL], trusted: [TEAM] });
    await h.requests.place(APPROVAL);
    const approve = buttonsOf(h.posted).find((b) =>
      b.actionId.includes("approve"),
    );
    if (!approve) throw new Error("no approve button");
    await click(h, approve, { userId: "U-STRANGER" });
    h.state.links.length = 0;
    await click(h, approve, { userId: EMAIL.externalUserId });
    expect(h.decided).toEqual([]);
    expect(h.notes).toEqual([
      "Only Ada can answer this.",
      "Only Ada can answer this.",
    ]);
  });

  /**
   * TEST_SCENARIO: The owner turned cards off before pressing the button that an
   * emailed card still shows, so the click is refused with the note from before
   * email pairings counted and nothing is decided.
   */
  it("refuses a click that arrives after the cards were turned off", async () => {
    const h = harness({ links: [EMAIL], trusted: [TEAM] });
    await h.requests.place(APPROVAL);
    const approve = buttonsOf(h.posted).find((b) =>
      b.actionId.includes("approve"),
    );
    if (!approve) throw new Error("no approve button");
    h.state.on = false;
    await click(h, approve);
    expect(h.decided).toEqual([]);
    expect(h.notes).toEqual([
      `Run /${BRAND} login once, so your answers in Slack count.`,
    ]);
  });
});

describe("a question card's answer", () => {
  /**
   * TEST_SCENARIO: A question card outside the owner's list answers only from the
   * workspace it was drawn in: its button carries the question's id alone, so a
   * press from another workspace is refused privately and answers nothing.
   */
  it("answers only in the workspace the card was drawn in", async () => {
    const h = harness({ links: [SIGNED], trusted: [], questions: true });
    expect(await h.requests.placeQuestion(QUESTION)).toEqual({ placed: 1 });
    const fields = {
      [OWNER_QUESTION_TEXT_BLOCK]: {
        [OWNER_QUESTION_TEXT_ACTION]: { value: "Yes" },
      },
    };
    const answerFrom = (teamId: string) =>
      h.requests.answerQuestion({
        runId: QUESTION,
        fields,
        slackUserId: SIGNED.externalUserId,
        teamId,
        inList: false,
        reply: async (text) => {
          h.notes.push(text);
        },
      });
    await answerFrom(OTHER);
    expect(h.answered).toEqual([]);
    expect(h.notes).toEqual([
      "That question was not asked in this workspace, so answer it in the DM it came in, or in the app.",
    ]);
    await answerFrom(TEAM);
    expect(h.answered).toEqual(["Yes"]);
  });
});

describe("a card's button dispatched through the worker", () => {
  /**
   * TEST_SCENARIO: A click reaches the decision through the worker's own Slack
   * action handling, not a call the test makes: the worker reads the clicker's
   * link, finds the card's drawing in the event's workspace and answers the
   * request as the owner, and the same button in another workspace answers
   * nothing.
   */
  it("answers from the card's workspace and refuses another", async () => {
    const cards = cardMemory();
    const decided: {
      requestId: string;
      answer: string;
      ownerSub: string;
      slackUserId: string;
      teamId: string;
    }[] = [];
    const view = baseView();
    const blocks: unknown[][] = [];
    const h = slackWorkerHarness({
      linkedSub: OWNER,
      linkSource: "email",
      linkTeamId: TEAM,
      linkedSlackUsers: [EMAIL.externalUserId],
      deps: {
        slackEmailPairingWorkspaces: [TEAM],
        ownerRequestsOptIn: {
          mode: "user",
          isOn: async () => true,
          set: async () => {},
        },
        listWorkspaces: async () => [TEAM],
        ownerRequestReach: async () => "ok" as const,
        ownerRequests: fakePorts(cards, view, decided),
      },
    });
    h.gw.setGrantedScopes(["im:write"]);
    await h.worker.connect();
    const post = h.gw.postMessage.bind(h.gw);
    h.gw.postMessage = async (args) => {
      if (args.blocks) blocks.push(args.blocks);
      return post(args);
    };
    expect(await h.worker.placeOwnerRequest(APPROVAL)).toEqual({ placed: 1 });
    const approve = buttonsOf(blocks.map((value) => ({ blocks: value }))).find(
      (button) => button.actionId.includes("approve"),
    );
    if (!approve) throw new Error("no approve button");
    const dispatch = (teamId: string) =>
      h.gw.fireMessageAction({
        actionId: approve.actionId,
        value: approve.value,
        userId: EMAIL.externalUserId,
        teamId,
        channelId: `D-${EMAIL.externalUserId}`,
      });
    await dispatch(OTHER);
    expect(decided).toEqual([]);
    await dispatch(TEAM);
    expect(decided).toHaveLength(1);
    expect(decided[0]).toMatchObject({ requestId: APPROVAL, teamId: TEAM });
  });
});
