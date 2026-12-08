import { describe, it, expect } from "vitest";
import { configureLogger } from "../../core/logger.js";
import { linkAnswersApprovals } from "../../modules/channels/domain/slack-approval-link.js";
import {
  answerOfAction,
  buttonTargetOfValue,
  type OwnerCardThread,
} from "../../modules/channels/domain/owner-request-cards.js";
import { createFakeSlackGateway } from "../../modules/channels/infrastructure/fake-slack-gateway.js";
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
const BRAND = "acme";

interface Link extends SlackLink {
  keycloakSub: string;
}

function cardMemory(audience: string[] = []): OwnerRequestCardsRepository & {
  all(): OwnerCard[];
  itemsOf(cardId: string): OwnerCardItem[];
} {
  const cards = new Map<string, OwnerCard>();
  const items = new Map<string, OwnerCardItem[]>();
  const closedAt = new Map<string, Date>();
  let seq = 0;
  const same = (
    a: {
      ownerSub: string;
      agentId: string;
      teamId: string;
      kind: OwnerCard["kind"];
    },
    b: {
      ownerSub: string;
      agentId: string;
      teamId: string;
      kind: OwnerCard["kind"];
    },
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
      threads: [] as OwnerCardThread[],
      agentName: null,
      lastChange: new Date(),
      createdAt: new Date(),
      sealedAt: null,
    };
    cards.set(card.id, card);
    items.set(card.id, []);
    return card;
  };
  const api: OwnerRequestCardsRepository = {
    async openCard(input) {
      const found = [...cards.values()].find(
        (card) =>
          !closedAt.has(card.id) && card.sealedAt === null && same(card, input),
      );
      return found ?? make(input);
    },
    async createCard(input) {
      return make(input);
    },
    async findOpenCards(input) {
      return [...cards.values()].filter(
        (card) =>
          card.ownerSub === input.ownerSub &&
          card.agentId === input.agentId &&
          card.kind === input.kind &&
          !closedAt.has(card.id),
      );
    },
    async cardsOfRequest(requestId) {
      return [...cards.values()].filter((card) =>
        (items.get(card.id) ?? []).some((it) => it.requestId === requestId),
      );
    },
    async items(cardId) {
      return items.get(cardId) ?? [];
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
      Object.assign(cards.get(cardId)!, posted);
    },
    async clearPost(cardId) {
      Object.assign(cards.get(cardId)!, {
        dmChannel: null,
        messageTs: null,
        postedAt: null,
        recipientUserId: null,
      });
    },
    async setThreads(cardId, threads) {
      cards.get(cardId)!.threads = threads;
    },
    async setDrawn(cardId, drawn) {
      Object.assign(cards.get(cardId)!, drawn);
    },
    async buttonRequests(input) {
      const card = cards.get(input.cardId);
      if (!card || card.teamId !== input.teamId) return null;
      const buttons = (
        card as OwnerCard & { buttons?: Record<string, string[]> }
      ).buttons;
      return buttons?.[input.key] ?? null;
    },
    async openCardsOfAgent(agentId) {
      return [...cards.values()].filter(
        (card) => card.agentId === agentId && !closedAt.has(card.id),
      );
    },
    async saveListButtons() {},
    async listButtonRequests() {
      return null;
    },
    async touch(cardId) {
      cards.get(cardId)!.lastChange = new Date();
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
      cards.get(cardId)!.sealedAt = new Date();
    },
    async close(cardId) {
      closedAt.set(cardId, new Date());
    },
    async openCards(limit) {
      return [...cards.values()]
        .filter((card) => !closedAt.has(card.id))
        .slice(0, limit);
    },
    async openCardsInTeam(ownerSub, teamId) {
      return [...cards.values()].filter(
        (card) =>
          card.ownerSub === ownerSub &&
          card.teamId === teamId &&
          !closedAt.has(card.id),
      );
    },
    async openCardsOf(ownerSub) {
      return [...cards.values()].filter(
        (card) => card.ownerSub === ownerSub && !closedAt.has(card.id),
      );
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
      return audience;
    },
    async placedSince() {
      return [];
    },
  };
  return Object.assign(api, {
    all: () => [...cards.values()],
    itemsOf: (cardId: string) => items.get(cardId) ?? [],
  });
}

function harness(opts: {
  links: Link[];
  trusted: readonly string[];
  on?: boolean;
  audience?: string[];
  view?: Partial<CardView>;
}) {
  const gw = createFakeSlackGateway();
  const posted: { channel: string; text: string; blocks?: unknown[] }[] = [];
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
  const ports: OwnerRequestPortsForSlack = {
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
  const gate = async (
    _ownerSub: string,
    link: SlackLink,
    workspace: string,
  ): Promise<LinkAnswer> => {
    if (link.source === "oauth") return "answers";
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
    networkSettingsUrl: () => "http://ui/network",
    appUrl: "http://ui/",
    commandName: BRAND,
  });
  return { gw, cards, requests, decided, notes, state, view, posted };
}

type CardView = Omit<OwnerRequestView, "agentName">;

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
      `Run /${BRAND} login once: your Slack account here was linked by email, and that link does not answer in this workspace, so your answers here do not count until you do.`,
    ]);
  });

  /**
   * TEST_SCENARIO: The workspace left the trust list after the card went out, so
   * the next change redacts the old post and gives an owner with a sign-in link
   * there the card in that link's DM instead of in the email DM.
   */
  it("redacts a post whose DM no link may answer in any more", async () => {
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
    expect(h.gw.readDirectMessageOpens()).toEqual([
      EMAIL.externalUserId,
      SIGNED.externalUserId,
    ]);
    const [card] = h.cards.all();
    expect(card?.recipientUserId).toBe(SIGNED.externalUserId);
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
