import { describe, it, expect } from "vitest";
import { configureLogger } from "../../core/logger.js";
import { linkAnswersApprovals } from "../../modules/channels/domain/slack-approval-link.js";
import {
  answerOfAction,
  buttonTargetOfValue,
  type OwnerCardThread,
} from "../../modules/channels/domain/owner-request-cards.js";
import {
  OWNER_QUESTION_TEXT_ACTION,
  OWNER_QUESTION_TEXT_BLOCK,
} from "../../modules/channels/domain/owner-question-card.js";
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
import { slackWorkerHarness } from "../helpers/slack-worker.js";

/**
 * TEST_OVERVIEW: A request card in an owner's Slack DM and the click that answers
 * it. A card goes only to a link that answers approvals in its workspace, and a
 * click answers only from the workspace the card was posted to; a refusal stays
 * private to the clicker. Only an email pairing is affected: a sign-in link
 * delivers and answers as it did before email pairings counted. When the
 * operator stops trusting a workspace, the cards already in its email DMs are
 * redacted once at boot, and their approvals stay pending.
 */

configureLogger({ level: "error", write: () => {} });

const OWNER = "kc|owner-1";
const TEAM = "T1";
const OTHER = "T2";
const APPROVAL = "req-1";
const QUESTION = "run-1";
const BRAND = "acme";
const RETIRED = "This card is out of date. Answer in the app.";

interface Link extends SlackLink {
  keycloakSub: string;
}

/* UNIT_BOUNDARY_DESCRIPTION: the cards the module writes, held the way the real
 * repository serves them: every call hands back a detached copy, so a stale copy
 * cannot pass for the row another task wrote in the meantime. */
function cardMemory(audience: string[] = []): OwnerRequestCardsRepository & {
  all(): OwnerCard[];
  closed(): string[];
  itemsOf(cardId: string): OwnerCardItem[];
} {
  const rows = new Map<string, OwnerCard>();
  const items = new Map<string, OwnerCardItem[]>();
  const closedCards = new Set<string>();
  let seq = 0;
  const snapshot = (card: OwnerCard): OwnerCard => ({
    ...card,
    threads: card.threads.map((thread) => ({ ...thread })),
  });
  const open = (card: OwnerCard) => !closedCards.has(card.id);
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
    async setThreads(cardId, threads) {
      rows.get(cardId)!.threads = threads.map((thread) => ({ ...thread }));
    },
    async setDrawn(cardId, drawn) {
      Object.assign(rows.get(cardId)!, drawn);
    },
    async buttonRequests(input) {
      const card = rows.get(input.cardId);
      if (!card || (input.teamId !== undefined && card.teamId !== input.teamId))
        return null;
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
      closedCards.add(cardId);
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
    closed: () => [...closedCards],
    itemsOf: (cardId: string) =>
      (items.get(cardId) ?? []).map((item) => ({ ...item })),
  });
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

function harness(opts: {
  links: Link[];
  trusted: string[];
  on?: boolean;
  workspaces?: string[];
  audience?: string[];
  questions?: boolean;
  view?: Partial<CardView>;
}) {
  const gateway = createFakeSlackGateway();
  const posted: { channel: string; text: string; blocks?: unknown[] }[] = [];
  const post = gateway.postMessage.bind(gateway);
  gateway.postMessage = async (args) => {
    posted.push({
      channel: args.channel,
      text: args.text,
      ...(args.blocks ? { blocks: args.blocks } : {}),
    });
    return post(args);
  };
  const gw = gateway;
  const cards = cardMemory(opts.audience);
  const decided: {
    requestId: string;
    answer: string;
    ownerSub: string;
    slackUserId: string;
    teamId: string;
  }[] = [];
  const notes: string[] = [];
  const answered: string[] = [];
  const state = {
    links: opts.links,
    trusted: [...opts.trusted],
    workspaces: opts.workspaces ?? [TEAM],
    on: opts.on ?? true,
  };
  const view = baseView(opts.view);
  const ports = fakePorts(cards, view, decided);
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
    trustedWorkspaces: state.trusted,
    workspaces: async () => state.workspaces,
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
    answered,
    state,
    view,
    posted,
  };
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

function approveButton(h: ReturnType<typeof harness>): Button {
  const approve = buttonsOf(h.posted).find((button) =>
    button.actionId.includes("approve"),
  );
  if (!approve) throw new Error("no approve button");
  return approve;
}

describe("a card and the click that answers it", () => {
  /**
   * TEST_SCENARIO: An owner whose DM the Bridge paired by email in a trusted
   * workspace gets the card there, and its button answers the request.
   */
  it("posts to a trusted email DM and answers on its click", async () => {
    const h = harness({ links: [EMAIL], trusted: [TEAM] });
    expect(await h.requests.place(APPROVAL)).toEqual({ placed: 1 });
    expect(h.gw.readDirectMessageOpens()).toEqual([EMAIL.externalUserId]);
    await click(h, approveButton(h));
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
   * when that workspace is trusted too: a card's drawing counts only where it
   * was posted, and the refusal stays private to the clicker.
   */
  it("refuses the card button in another workspace, privately", async () => {
    const h = harness({ links: [EMAIL], trusted: [TEAM, OTHER] });
    await h.requests.place(APPROVAL);
    const before = h.gw.readUpdates().length;
    await click(h, approveButton(h), { teamId: OTHER });
    expect(h.decided).toEqual([]);
    expect(h.posted.map((post) => post.channel)).toEqual([
      `D-${EMAIL.externalUserId}`,
    ]);
    expect(h.gw.readUpdates()).toHaveLength(before);
    expect(h.notes).toEqual([
      "This card changed after it was drawn, so this button no longer knows its requests. Use the card as it is now, or answer in the app.",
    ]);
  });

  /**
   * TEST_SCENARIO: An email pairing in a workspace nobody vouched for, and one
   * the pairing made before it recorded a workspace, get no card at all.
   */
  it("delivers nothing to an untrusted or team-less email link", async () => {
    const untrusted = harness({ links: [EMAIL], trusted: [] });
    expect(await untrusted.requests.place(APPROVAL)).toEqual({ placed: 0 });
    expect(untrusted.posted).toEqual([]);
    const legacy = harness({
      links: [{ ...EMAIL, teamId: null }],
      trusted: [TEAM],
    });
    expect(await legacy.requests.place(APPROVAL)).toEqual({ placed: 0 });
  });

  /**
   * TEST_SCENARIO: The operator stops trusting the workspace after the card went
   * out, so a click that follows decides nothing and is told why.
   */
  it("refuses a click once the workspace is no longer trusted", async () => {
    const h = harness({ links: [EMAIL], trusted: [TEAM] });
    await h.requests.place(APPROVAL);
    const approve = approveButton(h);
    h.state.trusted.length = 0;
    await click(h, approve);
    expect(h.decided).toEqual([]);
    expect(h.notes).toEqual([
      `Run /${BRAND} login once: your Slack account here was linked by email, and that link does not verify this account in this workspace, so your answers here do not count until you do.`,
    ]);
  });

  /**
   * TEST_SCENARIO: The owner turned the feature off, so the click gets the note
   * from before email pairings counted, word for word.
   */
  it("keeps main's refusal note while the feature is off", async () => {
    const h = harness({ links: [EMAIL], trusted: [TEAM] });
    await h.requests.place(APPROVAL);
    const approve = approveButton(h);
    h.state.on = false;
    await click(h, approve);
    expect(h.decided).toEqual([]);
    expect(h.notes).toEqual([
      `Run /${BRAND} login once, so your answers in Slack count.`,
    ]);
  });

  /**
   * TEST_SCENARIO: Someone else's click, and one from a Slack account whose link
   * the owner removed, answer nothing and are told whose card it is.
   */
  it("refuses a click from another person or an unlinked account", async () => {
    const h = harness({ links: [EMAIL], trusted: [TEAM] });
    await h.requests.place(APPROVAL);
    const approve = approveButton(h);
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
   * TEST_SCENARIO: A card a sign-in link delivered keeps main's path: it goes to
   * that DM, its click answers, and two sign-in links in one workspace keep one
   * attempt each, the second editing the post the first made.
   */
  it("delivers and answers for a sign-in link as before", async () => {
    const h = harness({ links: [SIGNED], trusted: [] });
    expect(await h.requests.place(APPROVAL)).toEqual({ placed: 1 });
    expect(h.gw.readDirectMessageOpens()).toEqual([SIGNED.externalUserId]);
    await click(h, approveButton(h), { userId: SIGNED.externalUserId });
    expect(h.decided).toHaveLength(1);
    const two = harness({
      links: [SIGNED, { ...SIGNED, externalUserId: "U-SIGNED-2" }],
      trusted: [],
    });
    expect(await two.requests.place(APPROVAL)).toEqual({ placed: 2 });
    expect(two.gw.readDirectMessageOpens()).toEqual([SIGNED.externalUserId]);
    expect(two.posted).toHaveLength(1);
    expect(two.gw.readUpdates()).toHaveLength(1);
  });

  /**
   * TEST_SCENARIO: An email pairing's question card answers only from the
   * workspace its link names: a press in another trusted workspace is refused
   * privately and answers nothing, while the same press in its own answers.
   */
  it("answers an email question only in its own workspace", async () => {
    const h = harness({
      links: [EMAIL],
      trusted: [TEAM, OTHER],
      questions: true,
    });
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
        slackUserId: EMAIL.externalUserId,
        teamId,
        inList: false,
        reply: async (text) => {
          h.notes.push(text);
        },
      });
    await answerFrom(OTHER);
    expect(h.answered).toEqual([]);
    expect(h.notes).toEqual([
      `Run /${BRAND} login once: your Slack account here was linked by email, and that link does not verify this account in this workspace, so your answers here do not count until you do.`,
    ]);
    await answerFrom(TEAM);
    expect(h.answered).toEqual(["Yes"]);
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
});

describe("the boot-time close of cards in a workspace an operator stopped trusting", () => {
  /**
   * TEST_SCENARIO: One process restarts after the operator removed a workspace
   * from the trust list. The card in that workspace's email DM is redacted in
   * place and closed, its approval stays pending with its row waiting, and the
   * cards of a still-trusted workspace and of a sign-in link are left alone.
   */
  it("redacts only the cards of a removed workspace's email DM", async () => {
    const other: Link = { ...EMAIL, externalUserId: "U-OTHER", teamId: OTHER };
    const h = harness({
      links: [EMAIL, other],
      trusted: [TEAM, OTHER],
      workspaces: [TEAM, OTHER],
    });
    await h.requests.place(APPROVAL);
    expect(h.gw.readDirectMessageOpens().sort()).toEqual(
      [EMAIL.externalUserId, other.externalUserId].sort(),
    );
    h.state.trusted.splice(h.state.trusted.indexOf(TEAM), 1);
    expect(await h.requests.closeUntrustedCards()).toBe(1);
    const redacted = h.gw
      .readUpdates()
      .find((update) => update.text === RETIRED);
    expect(redacted?.channel).toBe(`D-${EMAIL.externalUserId}`);
    expect(h.gw.readUpdates().filter((u) => u.text === RETIRED)).toHaveLength(
      1,
    );
    const [card] = h.cards.all();
    expect(h.cards.closed()).toContain(card?.id);
    expect(h.decided).toEqual([]);
    expect(h.view.status).toBe("pending");
    expect(h.cards.itemsOf(card?.id ?? "").map((item) => item.state)).toEqual([
      "waiting",
    ]);
  });

  /**
   * TEST_SCENARIO: While every workspace stays trusted, and for an owner whose
   * DM a sign-in link reached, the boot-time close touches nothing.
   */
  it("touches no card while its workspace is trusted, or for a sign-in link", async () => {
    const trusted = harness({ links: [EMAIL, SIGNED], trusted: [TEAM] });
    await trusted.requests.place(APPROVAL);
    const before = trusted.gw.readUpdates().length;
    expect(await trusted.requests.closeUntrustedCards()).toBe(0);
    expect(trusted.gw.readUpdates()).toHaveLength(before);
    expect(trusted.cards.closed()).toEqual([]);
    const signed = harness({ links: [SIGNED], trusted: [] });
    await signed.requests.place(APPROVAL);
    expect(await signed.requests.closeUntrustedCards()).toBe(0);
    expect(signed.cards.closed()).toEqual([]);
  });
});

describe("a card's button dispatched through the worker", () => {
  /**
   * TEST_SCENARIO: A click reaches the decision through the worker's own Slack
   * action handling: the worker reads the clicker's link, finds the card's
   * drawing in the event's workspace and answers the request as the owner, while
   * the same button in another workspace answers nothing.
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
