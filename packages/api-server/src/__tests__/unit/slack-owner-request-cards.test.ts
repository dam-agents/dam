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
function cardMemory(
  audience: string[] = [],
  ownerLinks: () => Link[] = () => [],
): OwnerRequestCardsRepository & {
  all(): OwnerCard[];
  closed(): string[];
  seed(cards: OwnerCard[]): void;
  itemsOf(cardId: string): OwnerCardItem[];
} {
  const rows = new Map<string, OwnerCard>();
  const items = new Map<string, OwnerCardItem[]>();
  const closedCards = new Set<string>();
  const listButtons = new Map<string, string[]>();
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
      closedAt: null,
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
        .filter(
          (card) =>
            open(card) &&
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
      const buttons = (
        card as (OwnerCard & { buttons?: Record<string, string[]> }) | undefined
      )?.buttons;
      const ids = buttons?.[input.key];
      return card && ids ? { ids, teamId: card.teamId } : null;
    },
    async cardById(cardId) {
      const card = rows.get(cardId);
      return card ? snapshot(card) : null;
    },
    async detachPost(cardId, messageTs) {
      const card = rows.get(cardId)!;
      if (card.messageTs !== messageTs) return;
      Object.assign(card, {
        dmChannel: null,
        messageTs: null,
        postedAt: null,
      });
    },
    async emailPairingCardsInUntrustedTeams(input) {
      const links = ownerLinks();
      return [...rows.values()]
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        .filter(
          (card) =>
            open(card) &&
            card.messageTs !== null &&
            !input.trustedWorkspaces.includes(card.teamId) &&
            links.some(
              (link) =>
                link.source === "email" &&
                link.keycloakSub === card.ownerSub &&
                link.teamId === card.teamId,
            ) &&
            (input.afterId === null || card.id > input.afterId),
        )
        .slice(0, input.limit)
        .map(snapshot);
    },

    async openCardsOfAgent(agentId) {
      return [...rows.values()]
        .filter((card) => card.agentId === agentId && open(card))
        .map(snapshot);
    },
    async saveListButtons(ownerSub, buttons) {
      for (const [key, ids] of Object.entries(buttons))
        listButtons.set(`${ownerSub}:${key}`, ids);
    },
    async listButtonRequests(ownerSub, key) {
      return listButtons.get(`${ownerSub}:${key}`) ?? null;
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
    seed: (cards: OwnerCard[]) => {
      for (const card of cards) rows.set(card.id, card);
    },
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
  refused: string[] = [],
): OwnerRequestPortsForSlack {
  return {
    cards,
    view: async (id) => (id === view.id ? view : null),
    refuseUnreachable: async (id) => {
      refused.push(id);
      return true;
    },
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
  question?: { status: "asking" | "answered" };
  view?: Partial<CardView>;
}) {
  const gateway = createFakeSlackGateway();
  const posted: { channel: string; text: string; blocks?: unknown[] }[] = [];
  const updateFailure = { code: null as string | null };
  const update = gateway.updateMessage.bind(gateway);
  gateway.updateMessage = async (args) => {
    if (updateFailure.code)
      throw Object.assign(new Error(updateFailure.code), {
        data: { error: updateFailure.code },
      });
    return update(args);
  };
  const gwWith = gateway as typeof gateway & {
    failUpdates(code: string): void;
    allowUpdates(): void;
  };
  gwWith.failUpdates = (code: string) => {
    updateFailure.code = code;
  };
  gwWith.allowUpdates = () => {
    updateFailure.code = null;
  };
  const post = gateway.postMessage.bind(gateway);
  gateway.postMessage = async (args) => {
    posted.push({
      channel: args.channel,
      text: args.text,
      ...(args.blocks ? { blocks: args.blocks } : {}),
    });
    return post(args);
  };
  const gw = gwWith;
  const state = {
    links: opts.links,
    trusted: [...opts.trusted],
    workspaces: opts.workspaces ?? [TEAM],
    on: opts.on ?? true,
    serving: true,
    failClickerAfter: null as number | null,
    clickerReads: 0,
    gateFails: false,
    servingAfter: null as number | null,
    servingChecks: 0,
    turns: [] as { teamId: string; channelId: string; threadTs: string }[],
  };
  const cards = cardMemory(opts.audience, () => state.links);
  const decided: {
    requestId: string;
    answer: string;
    ownerSub: string;
    slackUserId: string;
    teamId: string;
  }[] = [];
  const notes: string[] = [];
  const answered: string[] = [];
  const view = baseView(opts.view);
  const refused: string[] = [];
  const ports = fakePorts(cards, view, decided, refused);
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
            status: opts.question?.status ?? ("asking" as const),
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
    if (state.gateFails) return "unknown";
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
    serving: async () => {
      state.servingChecks++;
      return (
        state.serving &&
        (state.servingAfter === null ||
          state.servingChecks <= state.servingAfter)
      );
    },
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
    addressedTurns: () =>
      state.turns.map((turn, index) => ({
        turnKey: `turn-${index}`,
        channelId: turn.channelId,
        threadTs: turn.threadTs,
        teamId: turn.teamId,
        startedBy: null,
        askers: [],
      })),
    ownerSentBy: async () => true,
    clickerOf: async (slackUserId) => {
      state.clickerReads++;
      if (
        state.failClickerAfter !== null &&
        state.clickerReads > state.failClickerAfter
      )
        throw new Error("identity store unavailable");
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
    refused,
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
      `Run /${BRAND} login once: your Slack account here was linked by email, and that link does not verify this account in this workspace, so your answers here do not count until you do.`,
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
   * TEST_SCENARIO: The identity read that authorizes an email click fails inside
   * the owner lock, so the click decides nothing: an inconclusive read must not
   * grant a decision.
   */
  it("refuses an email click whose identity read fails", async () => {
    const h = harness({ links: [EMAIL], trusted: [TEAM] });
    await h.requests.place(APPROVAL);
    const approve = approveButton(h);
    h.state.failClickerAfter = h.state.clickerReads + 1;
    await click(h, approve);
    expect(h.decided).toEqual([]);
    expect(h.notes).toEqual([
      `Run /${BRAND} login once: your Slack account here was linked by email, and that link does not verify this account in this workspace, so your answers here do not count until you do.`,
    ]);
    const early = harness({ links: [EMAIL], trusted: [TEAM] });
    await early.requests.place(APPROVAL);
    const earlyApprove = approveButton(early);
    early.state.failClickerAfter = 0;
    await click(early, earlyApprove);
    expect(early.decided).toEqual([]);
    expect(early.notes).toEqual(["Only Ada can answer this."]);
  });

  /**
   * TEST_SCENARIO: A sign-in link's question was answered elsewhere and the card
   * cannot be redrawn, so the clicker still gets main's acknowledgement rather
   * than silence.
   */
  it("acknowledges a settled sign-in question even when the redraw fails", async () => {
    const h = harness({
      links: [SIGNED],
      trusted: [],
      questions: true,
      question: { status: "answered" },
    });
    await h.requests.placeQuestion(QUESTION);
    const fields = {
      [OWNER_QUESTION_TEXT_BLOCK]: {
        [OWNER_QUESTION_TEXT_ACTION]: { value: "Yes" },
      },
    };
    h.cards.setItemState = async () => {
      throw new Error("db down");
    };
    await h.requests.answerQuestion({
      runId: QUESTION,
      fields,
      slackUserId: SIGNED.externalUserId,
      teamId: TEAM,
      inList: false,
      reply: async (text) => {
        h.notes.push(text);
      },
    });
    expect(h.answered).toEqual([]);
    expect(h.notes).toEqual(["Already answered."]);
  });

  /**
   * TEST_SCENARIO: The off-path gate. An owner has a sign-in link and a different
   * email-paired account in the same trusted workspace, and the card is in the
   * sign-in DM. After they turn cards off, a web decision still updates that
   * sign-in card as it does on main, because the pairing's DM is not the one
   * holding it.
   */
  it("keeps updating a sign-in card while a same-workspace pairing is off", async () => {
    const h = harness({ links: [SIGNED, EMAIL], trusted: [TEAM] });
    await h.requests.place(APPROVAL);
    expect(h.gw.readDirectMessageOpens()).toEqual([SIGNED.externalUserId]);
    const [card] = h.cards.all();
    expect(card?.dmChannel).toBe(`D-${SIGNED.externalUserId}`);
    h.state.on = false;
    h.view.status = "resolved";
    h.view.verdict = "allow";
    await h.requests.settle(APPROVAL);
    const updates = h.gw.readUpdates();
    expect(updates.length).toBeGreaterThan(0);
    expect(
      updates.every((u) => u.channel === `D-${SIGNED.externalUserId}`),
    ).toBe(true);
  });

  /**
   * TEST_SCENARIO: A card posted in the email pairing's own DM is not maintained
   * once that pairing cannot answer, even while a sign-in link of the same
   * workspace answers: the email DM stays as it was.
   */
  it("leaves a pairing's own DM unmaintained while the pairing is off", async () => {
    const h = harness({ links: [EMAIL], trusted: [TEAM] });
    await h.requests.place(APPROVAL);
    const [card] = h.cards.all();
    expect(card?.dmChannel).toBe(`D-${EMAIL.externalUserId}`);
    h.state.on = false;
    h.state.links.push(SIGNED);
    h.view.status = "resolved";
    h.view.verdict = "deny";
    await h.requests.settle(APPROVAL);
    expect(h.gw.readUpdates()).toEqual([]);
  });

  /**
   * TEST_SCENARIO: A trusted email owner's own approvals list offers buttons that
   * answer, so a list click decides the request without a card drawing.
   */
  it("answers a click on a nonempty approvals list", async () => {
    const h = harness({ links: [EMAIL], trusted: [TEAM] });
    const list = await h.requests.list(OWNER);
    const approve = buttonsOf([list]).find((button) =>
      button.actionId.includes("approve"),
    );
    if (!approve) throw new Error("no approve button");
    const answer = answerOfAction(approve.actionId);
    const target = buttonTargetOfValue(approve.value);
    if (!answer || !target) throw new Error("not an answer button");
    expect(target.kind).toBe("list");
    await h.requests.answer({
      target,
      answer,
      slackUserId: EMAIL.externalUserId,
      teamId: TEAM,
      reply: async (text) => {
        h.notes.push(text);
      },
    });
    expect(h.decided).toHaveLength(1);
    expect(h.notes).toEqual([]);
  });

  /**
   * TEST_SCENARIO: The owner's switch cannot be read while a turn's card is being
   * placed, so nothing is sent and nothing is denied: a read failure is retried,
   * never taken for a lost route.
   */
  it("retries a placement whose switch read failed, without denying", async () => {
    const h = harness({
      links: [EMAIL],
      trusted: [TEAM],
      view: { route: "turn" },
    });
    h.state.turns = [{ teamId: TEAM, channelId: "C1", threadTs: "1.1" }];
    h.state.gateFails = true;
    expect(await h.requests.place(APPROVAL)).toEqual({ placed: 0 });
    expect(h.refused).toEqual([]);
    expect(h.gw.readDirectMessageOpens()).toEqual([]);
    h.state.gateFails = false;
    expect(await h.requests.place(APPROVAL)).toEqual({ placed: 1 });
  });

  /**
   * TEST_SCENARIO: The email route is gone for the turn's own workspace, so the
   * held request is refused at once as main does when no link is left; while a
   * workspace of the turn can still take it, nothing is denied.
   */
  it("denies a turn only when no workspace of the turn can take it", async () => {
    const second = harness({
      links: [EMAIL],
      trusted: [TEAM],
      view: { route: "turn" },
    });
    second.state.turns = [{ teamId: TEAM, channelId: "C1", threadTs: "1.1" }];
    second.state.trusted.length = 0;
    expect(await second.requests.place(APPROVAL)).toEqual({ placed: 0 });
    expect(second.refused).toEqual([APPROVAL]);
    const elsewhere = harness({
      links: [{ ...SIGNED, teamId: OTHER }],
      trusted: [],
      workspaces: [TEAM, OTHER],
      view: { route: "turn" },
    });
    elsewhere.state.turns = [
      { teamId: TEAM, channelId: "C1", threadTs: "1.1" },
      { teamId: OTHER, channelId: "C2", threadTs: "2.2" },
    ];
    expect(await elsewhere.requests.place(APPROVAL)).toEqual({ placed: 1 });
    expect(elsewhere.refused).toEqual([]);
  });

  /**
   * TEST_SCENARIO: A card whose drawing was detached at boot is no longer a live
   * drawing, so an email question submission bound to it is refused rather than
   * decided from a post nobody sees.
   */
  it("refuses an email question whose drawing is gone", async () => {
    const h = harness({ links: [EMAIL], trusted: [TEAM], questions: true });
    expect(await h.requests.placeQuestion(QUESTION)).toEqual({ placed: 1 });
    const [card] = h.cards.all();
    await h.cards.detachPost(card?.id ?? "", card?.messageTs ?? "");
    const fields = {
      [OWNER_QUESTION_TEXT_BLOCK]: {
        [OWNER_QUESTION_TEXT_ACTION]: { value: "Yes" },
      },
    };
    await h.requests.answerQuestion({
      runId: QUESTION,
      fields,
      slackUserId: EMAIL.externalUserId,
      teamId: TEAM,
      inList: false,
      reply: async (text) => {
        h.notes.push(text);
      },
    });
    expect(h.answered).toEqual([]);
    expect(h.notes).toHaveLength(1);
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
   * place and its drawing detached, so the card keeps its waiting request, its
   * approval stays pending, and the card of a still-trusted workspace is left
   * alone; the sweep that follows places nothing and denies nothing.
   */
  it("redacts the removed workspace's email DM and leaves the approval pending", async () => {
    const other: Link = { ...EMAIL, externalUserId: "U-OTHER", teamId: OTHER };
    const h = harness({
      links: [EMAIL, other],
      trusted: [TEAM, OTHER],
      workspaces: [TEAM, OTHER],
      audience: [OWNER],
    });
    await h.requests.place(APPROVAL);
    expect(h.gw.readDirectMessageOpens().sort()).toEqual(
      [EMAIL.externalUserId, other.externalUserId].sort(),
    );
    const [before] = h.cards.all();
    h.state.trusted.splice(h.state.trusted.indexOf(TEAM), 1);
    expect(await h.requests.closeUntrustedCards()).toBe(1);
    const redacted = h.gw
      .readUpdates()
      .find((update) => update.text === RETIRED);
    expect(redacted?.channel).toBe(`D-${EMAIL.externalUserId}`);
    expect(h.gw.readUpdates().filter((u) => u.text === RETIRED)).toHaveLength(
      1,
    );
    const [after] = h.cards.all();
    expect(after?.id).toBe(before?.id);
    expect(after?.messageTs).toBeNull();
    expect(after?.dmChannel).toBeNull();
    expect(h.cards.closed()).toEqual([]);
    const opens = h.gw.readDirectMessageOpens().length;
    await h.requests.sweep();
    expect(h.gw.readDirectMessageOpens()).toHaveLength(opens);
    expect(h.refused).toEqual([]);
    expect(h.decided).toEqual([]);
    expect(h.view.status).toBe("pending");
    expect(h.cards.itemsOf(before?.id ?? "").map((item) => item.state)).toEqual(
      ["waiting"],
    );
  });

  /**
   * TEST_SCENARIO: An owner has a sign-in link and a different email-paired user
   * in one workspace, and that workspace leaves the trust list: the card in the
   * sign-in DM is the one posted, so it is not touched, and no email DM is opened
   * to look for it.
   */
  it("never touches a card whose DM is a sign-in link's", async () => {
    const h = harness({ links: [SIGNED, EMAIL], trusted: [TEAM] });
    await h.requests.place(APPROVAL);
    expect(h.gw.readDirectMessageOpens()).toEqual([SIGNED.externalUserId]);
    h.state.trusted.length = 0;
    h.gw.resetOutbound();
    const before = h.gw.readUpdates().length;
    expect(await h.requests.closeUntrustedCards()).toBe(0);
    expect(h.gw.readUpdates()).toHaveLength(before);
    const [card] = h.cards.all();
    expect(card?.messageTs).not.toBeNull();
  });

  /**
   * TEST_SCENARIO: A card that sorts past the first page of candidates is still
   * found, so a restart's pass is not limited by how many cards the install
   * holds.
   */
  it("reads every page of candidates", async () => {
    const h = harness({ links: [EMAIL], trusted: [TEAM] });
    await h.requests.place(APPROVAL);
    const [target] = h.cards.all();
    const earlier = Array.from({ length: 205 }, (_, index) => ({
      ...(target as OwnerCard),
      id: `card-earlier-${String(index).padStart(3, "0")}`,
      messageTs: `1${index}`,
      dmChannel: "D-SOMEONE-ELSE",
      lastChange: new Date(Date.now() - 60_000 - index * 1000),
    }));
    h.cards.seed(earlier);
    h.state.trusted.length = 0;
    expect(await h.requests.closeUntrustedCards()).toBe(1);
    const redacted = h.gw
      .readUpdates()
      .filter((update) => update.text === RETIRED);
    expect(redacted.map((update) => update.channel)).toEqual([
      `D-${EMAIL.externalUserId}`,
    ]);
  });

  /**
   * TEST_SCENARIO: A redaction Slack refuses keeps the post's coordinates, so the
   * next boot finds the exposed post and retries, and then detaches it.
   */
  it("retries a redaction a boot could not confirm", async () => {
    const h = harness({ links: [EMAIL], trusted: [TEAM] });
    await h.requests.place(APPROVAL);
    h.state.trusted.length = 0;
    h.gw.failUpdates("ratelimited");
    expect(await h.requests.closeUntrustedCards()).toBe(0);
    const [kept] = h.cards.all();
    expect(kept?.messageTs).not.toBeNull();
    h.gw.allowUpdates();
    expect(await h.requests.closeUntrustedCards()).toBe(1);
    const [after] = h.cards.all();
    expect(after?.messageTs).toBeNull();
  });

  /**
   * TEST_SCENARIO: The pass stops when this process is no longer the channels
   * leader, so a former leader writes nothing into the gateway it lost.
   */
  it("stops on a leadership handoff", async () => {
    const h = harness({ links: [EMAIL], trusted: [TEAM] });
    await h.requests.place(APPROVAL);
    h.state.trusted.length = 0;
    h.state.serving = false;
    expect(await h.requests.closeUntrustedCards()).toBe(0);
    const [card] = h.cards.all();
    expect(card?.messageTs).not.toBeNull();
  });

  /**
   * TEST_SCENARIO: A rule button keeps a sealed card open, so a sealed card in an
   * untrusted email DM is redacted too; a handoff during the owner lock stops the
   * pass before it writes.
   */
  it("includes a sealed card and stops when leadership ends inside the lock", async () => {
    const sealed = harness({ links: [EMAIL], trusted: [TEAM] });
    await sealed.requests.place(APPROVAL);
    const [card] = sealed.cards.all();
    await sealed.cards.seal(card?.id ?? "");
    sealed.state.trusted.length = 0;
    expect(await sealed.requests.closeUntrustedCards()).toBe(1);
    const stopped = harness({ links: [EMAIL], trusted: [TEAM] });
    await stopped.requests.place(APPROVAL);
    stopped.state.trusted.length = 0;
    stopped.state.servingAfter = 2;
    expect(await stopped.requests.closeUntrustedCards()).toBe(0);
    expect(stopped.state.servingChecks).toBeGreaterThan(2);
    const [kept] = stopped.cards.all();
    expect(kept?.messageTs).not.toBeNull();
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
    const signed = harness({ links: [SIGNED], trusted: [] });
    await signed.requests.place(APPROVAL);
    expect(await signed.requests.closeUntrustedCards()).toBe(0);
    const [card] = signed.cards.all();
    expect(card?.messageTs).not.toBeNull();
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

  /**
   * TEST_SCENARIO: The owner's own approvals list, drawn for a trusted email
   * pairing, offers a button that answers: the click reaches the decision without
   * a card drawing, because the list is the caller's own.
   */
  it("answers a list button of the owner's approvals", async () => {
    const cards = cardMemory();
    const decided: {
      requestId: string;
      answer: string;
      ownerSub: string;
      slackUserId: string;
      teamId: string;
    }[] = [];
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
        ownerRequests: fakePorts(cards, baseView(), decided),
      },
    });
    h.gw.setGrantedScopes(["im:write"]);
    await h.worker.connect();
    await h.gw.fireCommand({
      text: "approvals",
      userId: EMAIL.externalUserId,
      channelId: "C1",
      teamId: TEAM,
    });
    const list = h.gw.readCommandMessage();
    const approve = buttonsOf([{ blocks: list?.blocks }]).find((button) =>
      button.actionId.includes("approve"),
    );
    if (!approve) throw new Error("no approve button in the list");
    await h.gw.fireMessageAction({
      actionId: approve.actionId,
      value: approve.value,
      userId: EMAIL.externalUserId,
      teamId: TEAM,
      channelId: "C1",
      ephemeral: true,
    });
    expect(decided).toHaveLength(1);
    expect(decided[0]).toMatchObject({ requestId: APPROVAL, teamId: TEAM });
  });
});
