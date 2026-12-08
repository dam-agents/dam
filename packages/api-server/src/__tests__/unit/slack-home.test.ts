// TEST_OVERVIEW: The Home tab the platform draws in Slack, and the web app's
// TEST_OVERVIEW: addresses a Slack answer carries: who the page shows, what it
// TEST_OVERVIEW: links, and what it draws when it cannot build the page.
import { describe, expect, it } from "vitest";
import {
  ownerLinkedIn,
  slackDmHello,
} from "../../modules/channels/domain/slack-dm-bridge.js";
import {
  HOME_CLEANUP_ACTION,
  HOME_DISCONNECT_ACTION,
  slackHomeUnavailableView,
  slackHomeView,
} from "../../modules/channels/domain/slack-home.js";
import { homeActionOf } from "../../modules/channels/infrastructure/bolt-slack-gateway.js";
import { createSlackOwnerRequests } from "../../modules/channels/infrastructure/slack-owner-requests.js";
import type { OwnerCard } from "../../modules/channels/infrastructure/owner-request-cards-repository.js";
import {
  slackTurnContract,
  slackWebLinkSentences,
  webAppBase,
} from "../../modules/channels/infrastructure/slack-turn-copy.js";
import type { SlackOAuthPending } from "../../modules/channels/infrastructure/slack.js";
import { configureLogger } from "../../core/logger.js";
import { createMemoryTtlStore } from "../../core/ttl-store.js";
import { slackWorkerHarness } from "../helpers/slack-worker.js";

const VIEWER_A = "U0A";
const VIEWER_B = "U0B";
const TEAM = "T0TEAM";
const OTHER_TEAM = "T0OTHER";
const OWNER_A = "kc|owner-a";
const OWNER_B = "kc|owner-b";

function harness(
  opts: {
    /* TEST_SCENARIO: identity is keyed by workspace and Slack person, and agents
     * by owner, because a Home tab is drawn per person: a fixture that answers
     * the same for everyone hides a view published to the wrong viewer. */
    ownerLinks?: Record<string, string | null>;
    agentsByOwner?: Record<string, { id: string; name: string }[]>;
    breakLookup?: () => boolean;
    breakMint?: () => boolean;
    uiBaseUrl?: string;
  } = {},
) {
  const minted: SlackOAuthPending[] = [];
  const flows = createMemoryTtlStore<SlackOAuthPending>(600_000);
  const h = slackWorkerHarness({
    agentNames: { "agent-1": "Dammy" },
    slackOwnerIn: async (teamId, slackUserId) =>
      opts.ownerLinks?.[`${teamId}|${slackUserId}`] ?? null,
    ownedAgentNames: async (ownerSub) => {
      if (opts.breakLookup?.()) throw new Error("directory down");
      return opts.agentsByOwner?.[ownerSub] ?? [];
    },
    pendingOAuthFlows: {
      ...flows,
      set: async (key, value) => {
        if (opts.breakMint?.()) throw new Error("flow store down");
        minted.push(value);
        await flows.set(key, value);
      },
    },
    ...(opts.uiBaseUrl ? { deps: { uiBaseUrl: opts.uiBaseUrl } } : {}),
  });
  return {
    ...h,
    minted,
    page: () => JSON.stringify(h.gw.readHomeViews().at(-1)?.view ?? null),
  };
}

function linked(agentsByOwner: Record<string, { id: string; name: string }[]>) {
  return {
    ownerLinks: { [`${TEAM}|${VIEWER_A}`]: OWNER_A },
    agentsByOwner,
  };
}

describe("the Home tab of a person this workspace has no link for", () => {
  // TEST_SCENARIO: AC-44 — the page welcomes them and offers the very sign-in the DM offers, minted for that person and the IM Slack named on the open, so drawing the page needs no conversations.open.
  it("welcomes them and offers Get started", async () => {
    const h = harness();
    await h.worker.connect();
    await h.gw.fireHomeOpened({
      teamId: TEAM,
      userId: VIEWER_A,
      channel: "D-FROM-EVENT",
    });

    expect(h.gw.readHomeViews()).toHaveLength(1);
    expect(h.page()).toContain("Welcome to DAM");
    expect(h.page()).toContain("Get started");
    expect(h.page()).not.toContain("Your agents");
    expect(h.gw.readDirectMessageOpens()).toEqual([]);
    expect(h.minted).toEqual([
      expect.objectContaining({
        intent: "onboard",
        slackUserId: VIEWER_A,
        channelId: "D-FROM-EVENT",
        teamId: TEAM,
      }),
    ]);
  });

  // TEST_SCENARIO: a client that sends no conversation on the open still gets the button, on the DM the platform opens itself.
  it("opens the DM when Slack names no conversation", async () => {
    const h = harness();
    await h.worker.connect();
    await h.gw.fireHomeOpened({
      teamId: TEAM,
      userId: VIEWER_A,
      channel: null,
    });

    expect(h.gw.readDirectMessageOpens()).toEqual([VIEWER_A]);
    expect(h.minted).toEqual([
      expect.objectContaining({ channelId: `D-${VIEWER_A}`, teamId: TEAM }),
    ]);

    /* TEST_SCENARIO: an unlinked viewer whose DM cannot be looked up gets the
     * page that claims nothing, never a stale one and never a button that
     * leads nowhere. */
    h.gw.refuseOpenDirectMessage("ratelimited");
    await h.gw.fireHomeOpened({
      teamId: TEAM,
      userId: VIEWER_A,
      channel: null,
    });
    expect(h.page()).toContain("couldn't load");
    expect(h.page()).not.toContain("Get started");
  });
});

describe("the Home tab of a linked person", () => {
  // TEST_SCENARIO: AC-45 — every agent of theirs is a line naming it and linking its page in the web app, and the page needs no conversation of its own.
  it("lists their agents, each linked to its page", async () => {
    const h = harness(
      linked({
        [OWNER_A]: [
          { id: "agent-1", name: "Dammy" },
          { id: "agent-2", name: "Helper" },
        ],
      }),
    );
    h.gw.refuseOpenDirectMessage("ratelimited");
    await h.worker.connect();
    await h.gw.fireHomeOpened({ teamId: TEAM, userId: VIEWER_A });

    expect(h.page()).toContain("Your agents");
    expect(h.page()).toContain("http://ui/sandboxes/agent-1/setup|Dammy");
    expect(h.page()).toContain("http://ui/sandboxes/agent-2/setup|Helper");
    expect(h.gw.readDirectMessageOpens()).toEqual([]);
    expect(h.minted).toEqual([]);
  });

  // TEST_SCENARIO: AC-46 — the page carries the getting-started steps and the two web-app pages they need, Settings and Connections.
  it("shows the tips and the web app's pages", async () => {
    const h = harness(
      linked({ [OWNER_A]: [{ id: "agent-1", name: "Dammy" }] }),
    );
    await h.worker.connect();
    await h.gw.fireHomeOpened({ teamId: TEAM, userId: VIEWER_A });

    expect(h.page()).toContain("Getting started");
    expect(h.page()).toContain("http://ui/settings|Settings");
    expect(h.page()).toContain("http://ui/settings/connections|Connections");
    expect(h.page()).toContain("Never send a password, token or key here");
  });

  // TEST_SCENARIO: AC-45 — two people share one workspace and see only their own agents: the view published to each carries that person's list, and a linked viewer mints no sign-in.
  it("shows each person in one workspace only their own agents", async () => {
    const h = harness({
      ownerLinks: {
        [`${TEAM}|${VIEWER_A}`]: OWNER_A,
        [`${TEAM}|${VIEWER_B}`]: OWNER_B,
      },
      agentsByOwner: {
        [OWNER_A]: [{ id: "agent-a", name: "A's agent" }],
        [OWNER_B]: [{ id: "agent-b", name: "B's agent" }],
      },
    });
    await h.worker.connect();
    await h.gw.fireHomeOpened({ teamId: TEAM, userId: VIEWER_A });
    await h.gw.fireHomeOpened({ teamId: TEAM, userId: VIEWER_B });

    const views = h.gw.readHomeViews().map((view) => ({
      teamId: view.teamId,
      userId: view.userId,
      page: JSON.stringify(view.view),
    }));
    expect(views).toEqual([
      { teamId: TEAM, userId: VIEWER_A, page: expect.any(String) },
      { teamId: TEAM, userId: VIEWER_B, page: expect.any(String) },
    ]);
    expect(views[0]!.page).toContain("agent-a");
    expect(views[0]!.page).not.toContain("agent-b");
    expect(views[1]!.page).toContain("agent-b");
    expect(views[1]!.page).not.toContain("agent-a");
    expect(h.minted).toEqual([]);
  });

  // TEST_SCENARIO: AC-45 — the link decides per workspace: the same Slack id is drawn from the link of the workspace it was opened in, a legacy link that recorded no workspace names nobody while two installs are served, and only that legacy link pays for the install inventory read.
  it("draws each workspace from its own link", async () => {
    const h = harness({
      ownerLinks: { [`${TEAM}|${VIEWER_A}`]: OWNER_A },
      agentsByOwner: { [OWNER_A]: [{ id: "agent-1", name: "Dammy" }] },
    });
    await h.worker.connect();
    await h.gw.fireHomeOpened({ teamId: TEAM, userId: VIEWER_A });
    expect(h.page()).toContain("Your agents");

    await h.gw.fireHomeOpened({ teamId: OTHER_TEAM, userId: VIEWER_A });
    expect(h.page()).toContain("Welcome to DAM");
    expect(h.page()).not.toContain("Your agents");

    const legacy = { keycloakSub: OWNER_A, teamId: null };
    const served: string[][] = [];
    const inventory = (workspaces: string[]) => async () => {
      served.push(workspaces);
      return workspaces;
    };
    expect(
      await ownerLinkedIn(legacy, TEAM, inventory([TEAM, OTHER_TEAM])),
    ).toBeNull();
    expect(await ownerLinkedIn(legacy, TEAM, inventory([TEAM]))).toBe(OWNER_A);
    expect(
      await ownerLinkedIn(legacy, OTHER_TEAM, inventory([TEAM])),
    ).toBeNull();
    expect(
      await ownerLinkedIn(
        { keycloakSub: OWNER_A, teamId: OTHER_TEAM },
        TEAM,
        inventory([TEAM]),
      ),
    ).toBeNull();
    expect(await ownerLinkedIn(null, TEAM, inventory([TEAM]))).toBeNull();
    expect(served).toHaveLength(3);
    expect(
      await ownerLinkedIn(
        { keycloakSub: OWNER_A, teamId: TEAM },
        TEAM,
        async () => {
          throw new Error("the inventory is read for a legacy link only");
        },
      ),
    ).toBe(OWNER_A);
  });

  // TEST_SCENARIO: AC-45 — a read that could not answer replaces the page Slack kept showing: an identity or agent-list failure and a failed sign-in mint both draw the page that claims nothing, so the last account's agents never stay on screen.
  it("draws the page that claims nothing when the read fails", async () => {
    let broken = false;
    let mintBroken = false;
    const h = harness({
      ...linked({ [OWNER_A]: [{ id: "agent-a", name: "only-a" }] }),
      breakLookup: () => broken,
      breakMint: () => mintBroken,
    });
    await h.worker.connect();
    await h.gw.fireHomeOpened({ teamId: TEAM, userId: VIEWER_A });
    expect(h.page()).toContain("only-a");

    broken = true;
    await h.gw.fireHomeOpened({ teamId: TEAM, userId: VIEWER_A });
    expect(h.page()).toContain("couldn't load");
    expect(h.page()).not.toContain("only-a");
    expect(h.page()).not.toContain("http://ui/sandboxes");
    expect(h.page()).not.toContain("Get started");

    broken = false;
    await h.gw.fireHomeOpened({ teamId: TEAM, userId: VIEWER_B });
    expect(h.page()).toContain("Get started");

    mintBroken = true;
    await h.gw.fireHomeOpened({ teamId: TEAM, userId: VIEWER_B });
    expect(h.page()).toContain("couldn't load");
    expect(h.page()).not.toContain("Get started");
  });

  // TEST_SCENARIO: the app's own Home tab setting is the one refusal that is expected: it is noted once per workspace rather than on every open, and nothing else is logged as a failure.
  it("tolerates a tab that is off", async () => {
    const h = harness();
    await h.worker.connect();
    const lines: string[] = [];
    configureLogger({ level: "debug", write: (line) => lines.push(line) });
    h.gw.refuseHome("not_enabled");
    await h.gw.fireHomeOpened({ teamId: TEAM, userId: VIEWER_A });
    await h.gw.fireHomeOpened({ teamId: TEAM, userId: VIEWER_A });
    configureLogger({ level: "error", write: () => {} });

    expect(h.gw.readHomeViews()).toEqual([]);
    expect(
      lines.filter((line) =>
        String(JSON.parse(line).msg).startsWith("slack.home.off_in_slack_app"),
      ),
    ).toHaveLength(1);
  });
});

describe("the addresses the Home tab and a Slack answer carry", () => {
  // TEST_SCENARIO: AC-45 — a public base URL that ends in a slash is the same base: the Home links, the turn's links and the DM hello name one slash, and a base that carries a path keeps it.
  it("builds one address per page whatever the base's trailing slash", () => {
    expect(webAppBase("http://ui")).toBe("http://ui");
    expect(webAppBase("http://ui/")).toBe("http://ui");
    expect(webAppBase("https://app.example/dam//")).toBe(
      "https://app.example/dam",
    );
  });

  it("draws the Home tab from a base that ends in a slash", async () => {
    const h = harness({
      ...linked({ [OWNER_A]: [{ id: "agent-1", name: "Dammy" }] }),
      uiBaseUrl: "http://ui/",
    });
    await h.worker.connect();
    await h.gw.fireHomeOpened({ teamId: TEAM, userId: VIEWER_A });

    expect(h.page()).toContain("http://ui/sandboxes/agent-1/setup|Dammy");
    expect(h.page()).toContain("http://ui/settings|Settings");
    expect(h.page()).toContain("http://ui/settings/connections|Connections");
    expect(h.page()).not.toContain("http://ui//");
  });

  it("carries one slash in a turn's links", async () => {
    const h = slackWorkerHarness({
      channels: [{ id: "C1", name: "team", botIsMember: true }],
      deps: { uiBaseUrl: "http://ui/" },
    });
    await h.worker.connect();
    await h.gw.fireMention({
      user: VIEWER_A,
      channel: "C1",
      teamId: TEAM,
      ts: "1.1",
      text: "<@U-BOT> add a GitHub connection",
    });

    const prompt = JSON.stringify(h.prompts[0]);
    expect(prompt).toContain("http://ui/settings/connections");
    expect(prompt).toContain("http://ui/settings/api-keys");
    expect(prompt).not.toContain("http://ui//");
  });
});

describe("the Home page itself", () => {
  /* TEST_SCENARIO: a string cut at a code-point boundary holds no half of a
   * surrogate pair; this is what `String.prototype.isWellFormed` asserts and the
   * test compiler's library does not have. */
  const wellFormed = (text: string) =>
    !/[\uD800-\uDFFF]/.test(
      text.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, ""),
    );

  const page = (brandName: string) =>
    slackHomeView({
      brandName,
      agentsUrl: "http://ui/",
      settingsUrl: "http://ui/settings",
      connectionsUrl: "http://ui/settings/connections",
      linked: { agents: [] },
    }) as unknown as { blocks: { type: string; text?: { text: string } }[] };

  // TEST_SCENARIO: a configurable brand may be longer than a header holds or empty: the header is cut by code points, never inside an emoji, and a blank name still leaves a header Slack accepts.
  it("bounds the header to what Slack accepts", () => {
    const header = (view: {
      blocks: { type: string; text?: { text: string } }[];
    }) => view.blocks.find((block) => block.type === "header")!.text!.text;

    expect(header(page("n".repeat(151)))).toBe("n".repeat(150));
    expect(header(page("n".repeat(150)))).toBe("n".repeat(150));
    expect(header(page(""))).toBe("Home");
    expect(header(page("   "))).toBe("Home");

    const emoji = header(page("😀".repeat(200)));
    expect(Array.from(emoji)).toHaveLength(150);
    expect(wellFormed(emoji)).toBe(true);

    const welcome = JSON.stringify(
      slackHomeView({
        brandName: "😀".repeat(200),
        agentsUrl: "http://ui/",
        settingsUrl: "http://ui/settings",
        connectionsUrl: "http://ui/settings/connections",
        linked: null,
        getStartedUrl: "http://ui/sign-in",
      }),
    );
    expect(welcome).toContain("Welcome to 😀");
    expect(wellFormed(welcome)).toBe(true);
  });

  // TEST_SCENARIO: AC-45 — a long name and a full page stay within what Slack accepts, keep the tail pointing at the agent list, and a name that carries markup is drawn as text.
  it("bounds the agent rows and escapes their labels", () => {
    const agents = Array.from({ length: 20 }, (_, i) => ({
      name: `${"A very long agent name ".repeat(8)} ${i}`,
      url: `http://ui/sandboxes/agent-${i}/setup`,
    }));
    agents.push({ name: "the twenty-first", url: "http://ui/x" });
    const view = slackHomeView({
      brandName: "DAM",
      agentsUrl: "http://ui/",
      settingsUrl: "http://ui/settings",
      connectionsUrl: "http://ui/settings/connections",
      linked: { agents },
    });
    const sections = (view.blocks as { text?: { text: string } }[]).filter(
      (block) => block.text !== undefined,
    );
    for (const block of sections)
      expect(block.text!.text.length).toBeLessThanOrEqual(3000);
    const rendered = JSON.stringify(view);
    expect(rendered).toContain("…and 1 more in <http://ui/|your agent list>.");
    expect(rendered).not.toContain("the twenty-first");

    /* UNIT_BOUNDARY_DESCRIPTION: one name long enough to overflow a section on
     * its own is cut to what the section has left, and its link stays whole. */
    const oversized = slackHomeView({
      brandName: "DAM",
      agentsUrl: "http://ui/",
      settingsUrl: "http://ui/settings",
      connectionsUrl: "http://ui/settings/connections",
      linked: { agents: [{ name: "n".repeat(5_000), url: "http://ui/one" }] },
    });
    for (const block of (
      oversized.blocks as { text?: { text: string } }[]
    ).filter((b) => b.text !== undefined))
      expect(block.text!.text.length).toBeLessThanOrEqual(3000);
    expect(JSON.stringify(oversized)).toContain("http://ui/one|");

    const escaped = slackHomeView({
      brandName: "DAM",
      agentsUrl: "http://ui/",
      settingsUrl: "http://ui/settings",
      connectionsUrl: "http://ui/settings/connections",
      linked: {
        agents: [{ name: "<b>Dammy | co</b>\nnext", url: "http://ui/a" }],
      },
    });
    expect(JSON.stringify(escaped)).toContain(
      "http://ui/a|&lt;b&gt;Dammy co&lt;/b&gt; next",
    );

    /* UNIT_BOUNDARY_DESCRIPTION: a cut that lands inside an escape or inside an
     * emoji leaves neither half an entity nor half a character behind. */
    const cut = JSON.stringify(
      slackHomeView({
        brandName: "DAM",
        agentsUrl: "http://ui/",
        settingsUrl: "http://ui/settings",
        connectionsUrl: "http://ui/settings/connections",
        linked: {
          agents: [{ name: `${"&".repeat(2_000)}😀`, url: "http://ui/two" }],
        },
      }),
    );
    expect(wellFormed(cut)).toBe(true);
    expect(cut).not.toMatch(/&[a-z#0-9]*…>/i);
  });

  // TEST_SCENARIO: the page that claims nothing names no agent, links nothing and offers no sign-in.
  it("claims nothing on the page that could not be built", () => {
    const view = slackHomeUnavailableView({ brandName: "DAM" });
    const rendered = JSON.stringify(view);
    expect(rendered).toContain("couldn't load");
    expect(rendered).not.toContain("http://ui");
    expect(rendered).not.toContain("Get started");
    expect(rendered).not.toContain("Your agents");
  });
});

describe("what a Slack answer is told about the web app", () => {
  const links = {
    agents: "http://ui/",
    settings: "http://ui/settings",
    connections: "http://ui/settings/connections",
    apiKeys: "http://ui/settings/api-keys",
    agentPage: "http://ui/sandboxes/",
  };

  // TEST_SCENARIO: AC-50 — every Slack turn carries the web app's own addresses as Markdown, not as Slack link markup, so a request that is done in the browser is answered with the page that does it.
  it("carries the pages a person is sent to", () => {
    const contract = slackTurnContract({
      replyThreadTs: "1.1",
      eventTs: "1.1",
      canLookupUsers: false,
      permalink: null,
      identity: {
        brand: { name: "DAM", short: "dam" },
        botUserId: null,
        agentName: "Dammy",
      },
      reach: { isDirectMessage: true, ambient: false, channelHistory: null },
      owner: null,
      webLinks: links,
    });

    const sentences = slackWebLinkSentences(links);
    expect(contract).toContain(sentences);
    expect(sentences).toContain("http://ui/settings/connections");
    expect(sentences).toContain("http://ui/settings/api-keys");
    expect(sentences).toContain("as a Markdown link or the bare address");
    expect(sentences).not.toContain("<http://ui/settings|Settings>");
  });

  // TEST_SCENARIO: AC-50 — the DM's hello links the assistant's own page the same way, so a person who wants to change what it does is one press from the page that does it.
  it("links the agent's page from the DM's hello", () => {
    expect(
      slackDmHello({
        agentName: "Dammy",
        brandShort: "dam",
        webUrl: "http://ui/chat/agent-1",
        isDefault: true,
        otherAgentsBound: false,
      }),
    ).toContain("[open dam](http://ui/chat/agent-1)");
  });
});

/* UNIT_BOUNDARY_DESCRIPTION: What Disconnect closes, as the page and the click
 * both read it: one workspace's version of the person's link, the bindings of
 * one DM, the Bridge records and threads that DM put there, and the mark that
 * keeps anything from pairing the person back. The world below applies the
 * transaction's own rules — a link is proven per workspace, a record blocks only
 * its own conversation, a mark is undone only by the bind that saw it and could
 * still prove the person — and the real-Postgres check exercises the SQL. */
interface DisconnectWorldBinding {
  agentId: string;
  owner: string;
  teamId: string;
  slackChannelId: string;
}

function disconnectWorld(
  bindings: { agentId: string; owner: string; slackChannelId: string }[] = [],
  records: {
    agentId: string;
    slackChannelId: string;
    state: "active" | "revoked";
  }[] = [],
) {
  const world = {
    links: new Map([
      [VIEWER_A, { keycloakSub: OWNER_A, teamId: TEAM as string | null }],
    ]),
    bindings: bindings.map((binding): DisconnectWorldBinding => ({
      teamId: TEAM,
      ...binding,
    })),
    records: records.map((record) => ({ teamId: TEAM, ...record })),
    threads: [] as { agentId: string; teamId: string; channelId: string }[],
    cards: [] as {
      id: string;
      ownerSub: string;
      teamId: string;
      agentId: string;
      dmChannel: string | null;
      messageTs: string | null;
    }[],
    marks: new Set<string>(),
    calls: [] as {
      teamId: string;
      slackUserId: string;
      dmChannelId: string;
      ownerSub: string | null;
    }[],
    /* UNIT_BOUNDARY_DESCRIPTION: whether the write the click or the bind asks
     * for may run at all: the locked row has to name that person in that
     * workspace, as the database's transaction checks it. */
    proven(teamId: string, slackUserId: string, ownerSub: string): boolean {
      const link = world.links.get(slackUserId);
      return (
        link !== undefined &&
        link.keycloakSub === ownerSub &&
        link.teamId === teamId
      );
    },
    stateOf(agentId: string, teamId: string, channelId: string) {
      return world.records.find(
        (record) =>
          record.agentId === agentId &&
          record.teamId === teamId &&
          record.slackChannelId === channelId,
      )?.state;
    },
    disconnect(input: {
      teamId: string;
      dmChannelId: string;
      slackUserId: string;
      ownerSub: string | null;
    }): {
      cardId: string;
      ownerSub: string;
      teamId: string;
      agentId: string;
      kind: "turn";
      dmChannel: string;
      messageTs: string;
    }[] {
      const mark = `${input.teamId}|${input.slackUserId}`;
      if (input.ownerSub === null) {
        if (!world.marks.has(mark))
          throw new Error("no press of this person's to repeat");
      } else if (!world.proven(input.teamId, input.slackUserId, input.ownerSub))
        throw new Error("the link this write was resolved for is gone");
      /* UNIT_BOUNDARY_DESCRIPTION: the press clears the workspace it was made in,
       * as the SQL does: this workspace's rows of that DM, not another one's. */
      world.records = world.records.filter(
        (record) =>
          record.teamId !== input.teamId ||
          record.slackChannelId !== input.dmChannelId ||
          record.state !== "active",
      );
      world.bindings = world.bindings.filter(
        (binding) =>
          binding.teamId !== input.teamId ||
          binding.slackChannelId !== input.dmChannelId,
      );
      world.threads = world.threads.filter(
        (thread) =>
          thread.teamId !== input.teamId ||
          thread.channelId !== input.dmChannelId,
      );
      if (input.ownerSub !== null) world.links.delete(input.slackUserId);
      world.marks.add(mark);
      const drawings = world.cards
        .filter(
          (card) =>
            card.teamId === input.teamId &&
            card.dmChannel === input.dmChannelId,
        )
        .map((card) => {
          const was = { dmChannel: card.dmChannel, messageTs: card.messageTs };
          card.dmChannel = null;
          card.messageTs = null;
          return {
            cardId: card.id,
            ownerSub: card.ownerSub,
            teamId: card.teamId,
            agentId: card.agentId,
            kind: "turn" as const,
            dmChannel: was.dmChannel ?? "",
            messageTs: was.messageTs ?? "",
          };
        });
      return drawings;
    },
  };
  return world;
}

const DM = `D-${VIEWER_A}`;

function disconnectHarness(
  world: ReturnType<typeof disconnectWorld>,
  opts: { eligibilityFails?: () => boolean } = {},
) {
  /* UNIT_BOUNDARY_DESCRIPTION: the owner-request cards the press has to retire,
   * as the owner-requests module reads them: a card drawn into a DM carries that
   * DM as its destination, and forgetting it is what stops the next update
   * landing there. */
  const cards: {
    id: string;
    dmChannel: string | null;
    messageTs: string | null;
    ownerSub: string;
    agentId: string;
    teamId: string;
    kind: "turn";
    postedAt: Date;
    threads: never[];
    agentName: string;
    lastChange: Date;
    createdAt: Date;
    sealedAt: null;
  }[] = [
    { id: "card-dm", dmChannel: DM, messageTs: "9.1" },
    { id: "card-other", dmChannel: "D-SOMEONEELSE", messageTs: "9.2" },
  ].map((card) => ({
    ownerSub: OWNER_A,
    agentId: "agent-1",
    teamId: TEAM,
    kind: "turn" as const,
    postedAt: new Date(),
    threads: [],
    agentName: "Dammy",
    lastChange: new Date(),
    createdAt: new Date(),
    sealedAt: null,
    ...card,
  }));
  world.cards.push(
    ...cards
      .filter((card) => card.teamId === TEAM)
      .map((card) => ({
        id: card.id,
        ownerSub: card.ownerSub,
        teamId: card.teamId,
        agentId: card.agentId,
        dmChannel: card.dmChannel,
        messageTs: card.messageTs,
      })),
  );
  const h = slackWorkerHarness({
    agentNames: { "agent-1": "Dammy", "agent-2": "Helper" },
    slackOwnerIn: async (teamId, slackUserId) =>
      world.proven(
        teamId,
        slackUserId,
        world.links.get(slackUserId)?.keycloakSub ?? "",
      )
        ? world.links.get(slackUserId)!.keycloakSub
        : null,
    ownedAgentNames: async () => [
      { id: "agent-1", name: "Dammy" },
      { id: "agent-2", name: "Helper" },
    ],
    dmBridges: {
      /* UNIT_BOUNDARY_DESCRIPTION: a record closes its own conversation only, so
       * a whisper into a DM no record names any more still reaches the channel
       * binding its Session started from. */
      blocks: async (agentId, teamId, channelId) =>
        (world.stateOf(agentId, teamId, channelId) ?? "active") !== "active",
      releaseInChat: async () => "none" as const,
      pendingInChat: async () => [],
      closedFor: async () => [],
      homeDisconnect: {
        connected: async (teamId, dmChannelId) => {
          if (opts.eligibilityFails?.()) throw new Error("directory down");
          return world.bindings.some(
            (binding) =>
              binding.teamId === teamId &&
              binding.slackChannelId === dmChannelId,
          );
        },
        closed: async (teamId: string, slackUserId: string) =>
          world.marks.has(`${teamId}|${slackUserId}`),
        disconnect: async (input) => {
          world.calls.push(input);
          return world.disconnect(input);
        },
      },
    },
    deps: {
      ownerRequests: { cards: {} } as never,
      channelRegistry: {
        resolveSlackBindings: async (slackChannelId: string) =>
          world.bindings
            .filter((binding) => binding.slackChannelId === slackChannelId)
            .map((binding) => ({
              instanceName: binding.agentId,
              owner: binding.owner,
              teamId: binding.teamId,
              ambient: false,
              history: false,
              isDefault: true,
            })),
        resolveSlackChannelsByInstance: async (agentId: string) =>
          world.bindings
            .filter((binding) => binding.agentId === agentId)
            .map((binding) => ({
              id: binding.slackChannelId,
              teamId: binding.teamId,
            })),
      },
    } as never,
  });
  const page = () => JSON.stringify(h.gw.readHomeViews().at(-1)?.view ?? null);
  const ephemerals = () =>
    h.gw
      .readOutbound()
      .flatMap((record) => (record.kind === "ephemeral" ? [record.text] : []));
  const posted: { channel: string; ts: string }[] = [];
  const post = h.gw.postMessage.bind(h.gw);
  h.gw.postMessage = async (args) => {
    const result = await post(args);
    if (result) posted.push({ channel: args.channel, ts: result.ts });
    return result;
  };
  return { ...h, world, cards, page, ephemerals, posted };
}

describe("Disconnect on the Home tab", () => {
  // TEST_SCENARIO: AC-47 — the control is offered exactly while an Agent reaches the person's DM in this workspace, with Slack's own confirmation in front of it, and never to a person whose page is the welcome.
  it("offers Disconnect only while the DM is connected", async () => {
    const bound = disconnectHarness(
      disconnectWorld([
        { agentId: "agent-1", owner: OWNER_A, slackChannelId: DM },
      ]),
    );
    await bound.worker.connect();
    await bound.gw.fireHomeOpened({ teamId: TEAM, userId: VIEWER_A });
    expect(bound.page()).toContain(HOME_DISCONNECT_ACTION);
    expect(bound.page()).toContain('"confirm"');

    const alone = disconnectHarness(disconnectWorld());
    await alone.worker.connect();
    await alone.gw.fireHomeOpened({ teamId: TEAM, userId: VIEWER_A });
    expect(alone.page()).toContain("Your agents");
    expect(alone.page()).not.toContain(HOME_DISCONNECT_ACTION);

    const stranger = disconnectHarness(disconnectWorld());
    await stranger.worker.connect();
    await stranger.gw.fireHomeOpened({ teamId: TEAM, userId: VIEWER_B });
    expect(stranger.page()).toContain("Welcome to DAM");
    expect(stranger.page()).not.toContain(HOME_DISCONNECT_ACTION);
  });

  /* TEST_SCENARIO: a client that names no conversation on the open leaves the
   * control out rather than making the page open one for a person it showed a
   * list to. */
  it("leaves the control out when Slack names no DM", async () => {
    const h = disconnectHarness(
      disconnectWorld([
        { agentId: "agent-1", owner: OWNER_A, slackChannelId: DM },
      ]),
    );
    await h.worker.connect();
    await h.gw.fireHomeOpened({
      teamId: TEAM,
      userId: VIEWER_A,
      channel: null,
    });
    expect(h.page()).toContain("Your agents");
    expect(h.page()).not.toContain(HOME_DISCONNECT_ACTION);
  });

  // TEST_SCENARIO: AC-47 — pressed by the linked person, the DM's bindings of both owners go, their link in this workspace goes and the mark is written; the page comes back as the welcome and the next message there gets the way back and starts no turn.
  it("closes the DM and offers Get started again", async () => {
    const world = disconnectWorld([
      { agentId: "agent-1", owner: OWNER_A, slackChannelId: DM },
      { agentId: "agent-2", owner: OWNER_B, slackChannelId: DM },
    ]);
    const h = disconnectHarness(world);
    h.gw.setMessage(DM, { ts: "9.1", text: "an old card" });
    await h.worker.connect();
    await h.gw.fireHomeOpened({ teamId: TEAM, userId: VIEWER_A });

    await h.gw.fireHomeAction({
      actionId: HOME_DISCONNECT_ACTION,
      userId: VIEWER_A,
      teamId: TEAM,
    });

    expect(world.calls).toEqual([
      {
        teamId: TEAM,
        slackUserId: VIEWER_A,
        dmChannelId: DM,
        ownerSub: OWNER_A,
      },
    ]);
    expect(world.bindings).toEqual([]);
    expect(world.links.has(VIEWER_A)).toBe(false);
    expect(world.marks.has(`${TEAM}|${VIEWER_A}`)).toBe(true);
    expect(world.cards.map((card) => card.dmChannel)).toEqual([
      null,
      "D-SOMEONEELSE",
    ]);
    expect(h.gw.readUpdates()).toEqual([
      expect.objectContaining({
        channel: DM,
        ts: "9.1",
        text: expect.stringContaining("This DM was disconnected"),
      }),
    ]);
    expect(h.page()).toContain("Welcome to DAM");
    expect(h.page()).not.toContain(HOME_DISCONNECT_ACTION);

    h.gw.resetOutbound();
    await h.gw.fireDirectMessage({
      user: VIEWER_A,
      channel: DM,
      teamId: TEAM,
      ts: "1.1",
      text: "still there?",
    });
    expect(h.ephemerals()).toEqual([expect.stringContaining("Get started")]);
    expect(h.prompts).toEqual([]);
  });

  /* TEST_SCENARIO: AC-47 — nothing comes from the click but who pressed it
   * where: a person with no link in this workspace, a conversation that is not
   * their own 1:1 and a click that is not this control all close nothing. */
  it("closes nothing for a click that does not prove the person's DM", async () => {
    const unlinked = disconnectWorld([
      { agentId: "agent-1", owner: OWNER_A, slackChannelId: DM },
    ]);
    const stranger = disconnectHarness(unlinked);
    await stranger.worker.connect();
    await stranger.gw.fireHomeAction({
      actionId: HOME_DISCONNECT_ACTION,
      userId: VIEWER_B,
      teamId: TEAM,
    });
    /* UNIT_BOUNDARY_DESCRIPTION: the click reaches the transaction, which is where
     * the link is read; a person this workspace has no link for changes nothing. */
    expect(unlinked.bindings).toHaveLength(1);
    expect(unlinked.links.has(VIEWER_A)).toBe(true);
    expect(unlinked.marks.size).toBe(0);

    const elsewhere = disconnectWorld([
      { agentId: "agent-1", owner: OWNER_A, slackChannelId: DM },
    ]);
    const notTheirs = disconnectHarness(elsewhere);
    await notTheirs.worker.connect();
    notTheirs.gw.openDirectMessage = async () => `D-${VIEWER_B}`;
    await notTheirs.gw.fireHomeAction({
      actionId: HOME_DISCONNECT_ACTION,
      userId: VIEWER_A,
      teamId: TEAM,
    });
    expect(elsewhere.calls).toEqual([]);

    const otherAction = disconnectWorld([
      { agentId: "agent-1", owner: OWNER_A, slackChannelId: DM },
    ]);
    const wrong = disconnectHarness(otherAction);
    await wrong.worker.connect();
    await wrong.gw.fireHomeAction({
      actionId: "platform-something-else",
      userId: VIEWER_A,
      teamId: TEAM,
    });
    expect(otherAction.calls).toEqual([]);
  });

  // TEST_SCENARIO: AC-48 — a channel binding is not the DM's, so a Disconnect in the DM leaves it alone and a mention in that channel still reaches its Agent.
  it("keeps a channel agent answering", async () => {
    const world = disconnectWorld([
      { agentId: "agent-1", owner: OWNER_A, slackChannelId: DM },
      { agentId: "agent-1", owner: OWNER_A, slackChannelId: "C0TEAM" },
    ]);
    const h = disconnectHarness(world);
    h.gw.setChannels([{ id: "C0TEAM", name: "team", botIsMember: true }], TEAM);
    await h.worker.connect();
    await h.gw.fireHomeAction({
      actionId: HOME_DISCONNECT_ACTION,
      userId: VIEWER_A,
      teamId: TEAM,
    });
    expect(world.bindings).toEqual([
      {
        teamId: TEAM,
        agentId: "agent-1",
        owner: OWNER_A,
        slackChannelId: "C0TEAM",
      },
    ]);

    await h.gw.fireMention({
      user: VIEWER_A,
      channel: "C0TEAM",
      teamId: TEAM,
      ts: "2.1",
      text: "<@U-BOT> what is new?",
    });
    expect(h.prompts).toHaveLength(1);

    /* UNIT_BOUNDARY_DESCRIPTION: the Agent answers through its own reply, and
     * that answer lands in the thread the mention opened — in the channel, not in
     * the DM the person just closed. */
    const reply = await h.worker.reply("agent-1", {
      text: "here is the answer",
      conversationId: "C0TEAM",
      threadTs: "2.1",
    });
    expect(reply).toMatchObject({ ok: true });
    expect(
      h.gw
        .readOutbound()
        .flatMap((record) =>
          record.kind === "message" &&
          record.channel === "C0TEAM" &&
          record.threadTs === "2.1"
            ? [record.text]
            : [],
        ),
    ).toEqual([expect.stringContaining("here is the answer")]);
  });

  /* TEST_SCENARIO: AC-47/whispers — the record of a DM is not a veto over an
   * Agent's other conversations: an Agent bound to a channel and to the DM keeps
   * answering a whisper thread in that channel after the DM is closed. */
  it("keeps a dual-bound agent's channel whisper working", async () => {
    const world = disconnectWorld(
      [
        { agentId: "agent-1", owner: OWNER_A, slackChannelId: DM },
        { agentId: "agent-1", owner: OWNER_A, slackChannelId: "C0TEAM" },
      ],
      [{ agentId: "agent-1", slackChannelId: DM, state: "active" }],
    );
    const h = disconnectHarness(world);
    h.gw.setChannels([{ id: "C0TEAM", name: "team", botIsMember: true }], TEAM);
    await h.worker.connect();

    /* UNIT_BOUNDARY_DESCRIPTION: the whisper opens from the channel and lives in
     * the person's DM, so the DM's record is what would refuse it. */
    await h.gw.fireCommand({
      text: "whisper Dammy",
      userId: VIEWER_A,
      channelId: "C0TEAM",
      teamId: TEAM,
    });
    const rootTs = h.posted.find((entry) => entry.channel === DM)?.ts;
    expect(rootTs).toBeDefined();

    await h.gw.fireDirectMessage({
      user: VIEWER_A,
      channel: DM,
      ts: "4.1",
      threadTs: rootTs,
      text: "quietly: is it done?",
      channelType: "im",
    });
    expect(await h.settled(() => h.prompts.length === 1)).toBe(true);

    await h.gw.fireHomeAction({
      actionId: HOME_DISCONNECT_ACTION,
      userId: VIEWER_A,
      teamId: TEAM,
    });
    expect(world.stateOf("agent-1", TEAM, DM)).toBeUndefined();
    h.gw.resetOutbound();

    await h.gw.fireDirectMessage({
      user: VIEWER_A,
      channel: DM,
      ts: "4.2",
      threadTs: rootTs,
      text: "and this one?",
      channelType: "im",
    });
    expect(await h.settled(() => h.prompts.length === 2)).toBe(true);
    expect(h.ephemerals()).not.toContain(
      expect.stringContaining("released this conversation"),
    );
  });

  /* TEST_SCENARIO: yellow 1 — a lookup the page cannot make hides the control and
   * nothing else: a person whose agents loaded keeps their list. */
  it("hides only the control when the eligibility read fails", async () => {
    let broken = true;
    const h = disconnectHarness(
      disconnectWorld([
        { agentId: "agent-1", owner: OWNER_A, slackChannelId: DM },
      ]),
      { eligibilityFails: () => broken },
    );
    await h.worker.connect();
    await h.gw.fireHomeOpened({ teamId: TEAM, userId: VIEWER_A });
    expect(h.page()).toContain("http://ui/sandboxes/agent-1/setup|Dammy");
    expect(h.page()).not.toContain(HOME_DISCONNECT_ACTION);
    expect(h.page()).not.toContain("couldn't load");

    broken = false;
    await h.gw.fireHomeOpened({ teamId: TEAM, userId: VIEWER_A });
    expect(h.page()).toContain(HOME_DISCONNECT_ACTION);
  });

  /* TEST_SCENARIO: D435 limit 5 — the press clears the workspace it was made in,
   * as the SQL does: another workspace's binding of the same IM id stays. */
  it("clears only the clicked workspace's binding", async () => {
    const world = disconnectWorld([
      { agentId: "agent-1", owner: OWNER_A, slackChannelId: DM },
      { agentId: "agent-2", owner: OWNER_B, slackChannelId: DM },
    ]);
    world.bindings.push({
      teamId: OTHER_TEAM,
      agentId: "agent-2",
      owner: OWNER_B,
      slackChannelId: DM,
    });
    const h = disconnectHarness(world);
    await h.worker.connect();
    await h.gw.fireHomeAction({
      actionId: HOME_DISCONNECT_ACTION,
      userId: VIEWER_A,
      teamId: TEAM,
    });
    expect(world.bindings).toEqual([
      expect.objectContaining({ teamId: OTHER_TEAM, slackChannelId: DM }),
    ]);
  });

  /* TEST_SCENARIO: AC-47/records — the press lifts this DM's active pairings and
   * leaves a record another command released where it is: that Agent's own veto
   * is not the person's to undo from here. */
  it("leaves an independently released record blocking", async () => {
    const world = disconnectWorld(
      [
        { agentId: "agent-1", owner: OWNER_A, slackChannelId: DM },
        { agentId: "agent-2", owner: OWNER_B, slackChannelId: DM },
      ],
      [
        { agentId: "agent-1", slackChannelId: DM, state: "active" },
        { agentId: "agent-2", slackChannelId: DM, state: "revoked" },
      ],
    );
    const h = disconnectHarness(world);
    await h.worker.connect();
    await h.gw.fireHomeAction({
      actionId: HOME_DISCONNECT_ACTION,
      userId: VIEWER_A,
      teamId: TEAM,
    });
    expect(world.stateOf("agent-1", TEAM, DM)).toBeUndefined();
    expect(world.stateOf("agent-2", TEAM, DM)).toBe("revoked");
  });

  /* TEST_SCENARIO: AC-47/D435 — a connect that was already running when the press
   * landed may still write its binding; the person presses again and it goes. */
  it("removes a rebind when the person presses again", async () => {
    const world = disconnectWorld([
      { agentId: "agent-1", owner: OWNER_A, slackChannelId: DM },
    ]);
    const h = disconnectHarness(world);
    await h.worker.connect();
    await h.gw.fireHomeAction({
      actionId: HOME_DISCONNECT_ACTION,
      userId: VIEWER_A,
      teamId: TEAM,
    });
    expect(world.bindings).toEqual([]);

    /* UNIT_BOUNDARY_DESCRIPTION: the race this limit accepts — a connect that had
     * already passed its checks writes its row, and the person's sign-in puts the
     * link back, so a second press finds something to close. */
    world.bindings.push({
      teamId: TEAM,
      agentId: "agent-1",
      owner: OWNER_A,
      slackChannelId: DM,
    });
    world.links.set(VIEWER_A, { keycloakSub: OWNER_A, teamId: TEAM });
    await h.gw.fireHomeAction({
      actionId: HOME_DISCONNECT_ACTION,
      userId: VIEWER_A,
      teamId: TEAM,
    });
    expect(world.bindings).toEqual([]);
    expect(world.marks.has(`${TEAM}|${VIEWER_A}`)).toBe(true);
  });

  /* TEST_SCENARIO: D435 limit 4 — a connect that was already running when the
   * press landed may write its binding, and the person fixes it by pressing again
   * even though their link is gone: their own mark is what the repeat rests on,
   * the verified DM still gates it, and no replacement link is deleted. */
  it("offers the repeat and removes a binding without a link", async () => {
    const world = disconnectWorld([
      { agentId: "agent-1", owner: OWNER_A, slackChannelId: DM },
    ]);
    world.links.set(VIEWER_B, { keycloakSub: OWNER_B, teamId: TEAM });
    const h = disconnectHarness(world);
    await h.worker.connect();
    await h.gw.fireHomeAction({
      actionId: HOME_DISCONNECT_ACTION,
      userId: VIEWER_A,
      teamId: TEAM,
    });
    expect(world.links.has(VIEWER_A)).toBe(false);

    /* UNIT_BOUNDARY_DESCRIPTION: the racing connect's row, and nothing else, so
     * the repeat has something to close without any link returning. */
    world.bindings.push({
      teamId: TEAM,
      agentId: "agent-1",
      owner: OWNER_A,
      slackChannelId: DM,
    });
    await h.gw.fireHomeOpened({ teamId: TEAM, userId: VIEWER_A });
    expect(h.page()).toContain("Welcome to DAM");
    expect(h.page()).toContain(HOME_CLEANUP_ACTION);
    expect(h.page()).not.toContain(HOME_DISCONNECT_ACTION);

    await h.gw.fireHomeAction({
      actionId: HOME_CLEANUP_ACTION,
      userId: VIEWER_A,
      teamId: TEAM,
    });
    expect(world.bindings).toEqual([]);
    expect(world.calls.at(-1)).toEqual({
      teamId: TEAM,
      slackUserId: VIEWER_A,
      dmChannelId: DM,
      ownerSub: null,
    });
    /* UNIT_BOUNDARY_DESCRIPTION: the repeat deletes no link, so a colleague's
     * identity in this workspace is untouched by it. */
    expect(world.links.has(VIEWER_B)).toBe(true);
  });

  /* TEST_SCENARIO: and the control is not offered to a person this workspace
   * never saw press it, even when their DM holds a binding. */
  it("offers no repeat to a person with no press of their own", async () => {
    const world = disconnectWorld([
      { agentId: "agent-1", owner: OWNER_A, slackChannelId: DM },
    ]);
    const h = disconnectHarness(world);
    await h.worker.connect();
    await h.gw.fireHomeOpened({ teamId: TEAM, userId: VIEWER_B });
    expect(h.page()).toContain("Welcome to DAM");
    expect(h.page()).not.toContain(HOME_DISCONNECT_ACTION);

    await h.gw.fireHomeAction({
      actionId: HOME_DISCONNECT_ACTION,
      userId: VIEWER_B,
      teamId: TEAM,
    });
    expect(world.bindings).toHaveLength(1);
  });

  /* TEST_SCENARIO: AC-47/cards — every drawing left in that IM loses its stored
   * destination in the press's own transaction, whoever its card belonged to, and
   * Slack's copy is redacted where it stands. */
  it("retires every drawing in the IM, on every press", async () => {
    const world = disconnectWorld([
      { agentId: "agent-1", owner: OWNER_A, slackChannelId: DM },
    ]);
    const h = disconnectHarness(world);
    h.gw.setMessage(DM, { ts: "9.1", text: "an old card" });
    h.gw.setMessage(DM, { ts: "9.3", text: "another owner's card" });
    world.cards.push({
      id: "card-other-owner",
      ownerSub: OWNER_B,
      teamId: TEAM,
      agentId: "agent-2",
      dmChannel: DM,
      messageTs: "9.3",
    });
    await h.worker.connect();
    await h.gw.fireHomeAction({
      actionId: HOME_DISCONNECT_ACTION,
      userId: VIEWER_A,
      teamId: TEAM,
    });
    expect(world.cards.map((card) => card.dmChannel)).toEqual([
      null,
      "D-SOMEONEELSE",
      null,
    ]);
    expect(
      h.gw.readUpdates().map((update) => [update.channel, update.ts]),
    ).toEqual([
      [DM, "9.1"],
      [DM, "9.3"],
    ]);
  });

  /* TEST_SCENARIO: yellow — a conversation the click could not verify is never
   * handed back as the page's own, so no sign-in is minted for an IM the
   * counterpart check rejected. */
  it("draws nothing from a rejected conversation", async () => {
    const world = disconnectWorld([
      { agentId: "agent-1", owner: OWNER_A, slackChannelId: DM },
    ]);
    const h = disconnectHarness(world);
    await h.worker.connect();
    await h.gw.fireHomeOpened({ teamId: TEAM, userId: VIEWER_A });
    const drawn = h.gw.readHomeViews().length;
    h.gw.openDirectMessage = async () => `D-${VIEWER_B}`;

    await h.gw.fireHomeAction({
      actionId: HOME_DISCONNECT_ACTION,
      userId: VIEWER_A,
      teamId: TEAM,
    });
    expect(h.gw.readHomeViews()).toHaveLength(drawn);
    expect(world.bindings).toHaveLength(1);
  });
});

describe("what counts as a click on the Home tab", () => {
  const home = {
    type: "block_actions",
    view: { type: "home" },
    container: { type: "view" },
  };
  const button = { type: "button", action_id: HOME_DISCONNECT_ACTION };

  /* TEST_SCENARIO: only a button of the Home tab is the page's own control: a
   * modal's button, a message's button, an overflow and a submitted view arrive
   * through the same route and are never judged as it. */
  it("takes a button of a home view and nothing else", () => {
    expect(homeActionOf(home, button)).toEqual({
      actionId: HOME_DISCONNECT_ACTION,
    });
    expect(
      homeActionOf(
        {
          type: "block_actions",
          view: { type: "modal" },
          container: { type: "view" },
        },
        button,
      ),
    ).toBeNull();
    expect(
      homeActionOf(
        { type: "block_actions", container: { type: "message" } },
        button,
      ),
    ).toBeNull();
    expect(homeActionOf(home, { type: "overflow", action_id: "x" })).toBeNull();
    expect(
      homeActionOf({ type: "view_submission", view: { type: "home" } }, button),
    ).toBeNull();
  });
});

/* UNIT_BOUNDARY_DESCRIPTION: the owner-request module with as little around it as
 * the path under test needs: pending turn requests, and cards whose drawings a
 * Disconnect may have withdrawn. Nothing here reaches Slack, so a placement
 * answers `unreachable` exactly as a workspace without the message scope does. */
function ownerRequestsHarness(
  worldCards: Map<string, OwnerCard>,
  items: { cardId: string; requestId: string }[],
  options: { messageScope?: boolean } = {},
) {
  const refused: string[] = [];
  const posts: string[] = [];
  const ownerRequests = createSlackOwnerRequests({
    ports: {
      view: async (id: string) =>
        id === "req-1" || id === "req-2"
          ? {
              id,
              ownerSub: OWNER_A,
              agentId: "agent-1",
              cardAgentId: "agent-1",
              kind: "ext_authz",
              host: null,
              route: "turn",
              status: "pending",
              refusedIn: null,
              summary: "Wants to reach GitHub",
              call: null,
              template: null,
              message: null,
              decidedBy: null,
              createdAt: new Date().toISOString(),
            }
          : null,
      refuseUnreachable: async (id: string) => {
        refused.push(id);
        return true;
      },
      anyoneWaits: async () => true,
      waiting: async () => [],
      waitingFor: async () => [],
      releaseTurnWaits: async () => {},
      decide: async () => "not-actionable",
      cards: {
        findOpenCards: async () => [...worldCards.values()],
        /* UNIT_BOUNDARY_DESCRIPTION: a sealed card takes no request, so the module
         * opens a fresh one, as the repository's own `openCard` does. */
        openCard: async (input: { teamId: string }) => {
          const open = [...worldCards.values()].find(
            (card) => card.teamId === input.teamId && card.sealedAt === null,
          );
          if (open) return open;
          const created = {
            id: `card-new-${worldCards.size}`,
            ownerSub: OWNER_A,
            agentId: "agent-1",
            teamId: input.teamId,
            kind: "turn" as const,
            dmChannel: null,
            messageTs: null,
            postedAt: null,
            threads: [],
            agentName: "Dammy",
            lastChange: new Date(),
            createdAt: new Date(),
            sealedAt: null,
          };
          worldCards.set(created.id, created);
          return created;
        },
        items: async (cardId: string) =>
          items
            .filter((item) => item.cardId === cardId)
            .map((item) => ({
              cardId,
              requestKind: "approval" as const,
              requestId: item.requestId,
              host: null,
              state: "waiting" as const,
            })),
        /* UNIT_BOUNDARY_DESCRIPTION: the fact the guard rests on — this request
         * was delivered in a drawing a press had sealed. */
        deliveredOnSealed: async (requestId: string) =>
          items.some(
            (item) =>
              item.requestId === requestId &&
              worldCards.get(item.cardId)?.sealedAt !== null &&
              worldCards.get(item.cardId)?.sealedAt !== undefined,
          ),
        addItem: async (cardId: string, item: { requestId: string }) => {
          if (
            items.some(
              (held) =>
                held.cardId === cardId && held.requestId === item.requestId,
            )
          )
            return false;
          items.push({ cardId, requestId: item.requestId });
          return true;
        },
        touch: async () => {},
        setThreads: async () => {},
        setDrawn: async () => {},
        setPosted: async () => true,
        cardsOfRequest: async () => [...worldCards.values()],
        deleteEndedDismissals: async () => {},
        openCards: async () => [...worldCards.values()],
        ownersWhoGetCards: async () => [],
        placedSince: async () => [],
        close: async () => {},
        setItemState: async () => {},
      } as never,
    } as never,
    gateway: async () =>
      ({
        updateMessage: async () => {},
        openDirectMessage: async () => "D0NEW",
        deleteMessage: async () => true,
        postMessage: async (input: { channel: string }) => {
          posts.push(input.channel);
          return { ts: "1.1" };
        },
        getPermalink: async () => "https://fake/permalink",
      }) as never,
    slackLinksOf: async () => [{ externalUserId: "U0OTHER", teamId: "T0TEAM" }],
    workspaces: async () => ["T0TEAM"],
    hasScope: async () => options.messageScope ?? false,
    reachOf: async () => "ok" as const,
    optIn: {
      mode: "all",
      isOn: async () => true,
      set: async () => {},
    } as never,
    agentName: async () => "Dammy",
    ownerName: async () => null,
    addressedTurns: () =>
      [
        {
          agentId: "agent-1",
          teamId: "T0TEAM",
          channelId: "C1",
          threadTs: "1.1",
          turnKey: "k",
          addressed: true,
          startedBy: "U0OTHER",
          askers: ["U0OTHER"],
        },
      ] as never,
    ownerSentBy: async () => false,
    clickerOf: async () => null,
    ephemeral: async () => {},
    userName: async () => null,
    holdWindowMs: 1_800_000,
    ownerActive: async () => false,
    networkSettingsUrl: () => "http://ui/settings/network",
    appUrl: "http://ui/",
    commandName: "dam",
  });
  return { ownerRequests, refused, posts };
}

describe("a drawing a Disconnect withdrew", () => {
  const drawing = (over: Partial<OwnerCard>): OwnerCard => ({
    id: "card-dm",
    ownerSub: OWNER_A,
    agentId: "agent-1",
    teamId: "T0TEAM",
    kind: "turn",
    dmChannel: null,
    messageTs: null,
    postedAt: new Date(),
    threads: [],
    agentName: "Dammy",
    lastChange: new Date(),
    createdAt: new Date(),
    sealedAt: new Date(),
    ...over,
  });

  /* TEST_SCENARIO: red 5 — the exemption is per request, not per card: the request
   * the press delivered is never refused, while a request that only shares a
   * withdrawn card, or a request that was never delivered, still is. */
  it("exempts exactly the requests a press delivered", async () => {
    const delivered = ownerRequestsHarness(
      new Map([["card-dm", drawing({})]]),
      [{ cardId: "card-dm", requestId: "req-1" }],
    );
    await delivered.ownerRequests.waitChanged("req-1");
    await delivered.ownerRequests.place("req-1");
    expect(delivered.refused).toEqual([]);

    /* UNIT_BOUNDARY_DESCRIPTION: a sealed card takes no request, so a request that
     * came after the withdrawal reaches a fresh one — and, never delivered, is
     * refused when no workspace can draw it. */
    const afterWithdrawal = ownerRequestsHarness(
      new Map([["card-dm", drawing({})]]),
      [{ cardId: "card-dm", requestId: "req-1" }],
    );
    await afterWithdrawal.ownerRequests.place("req-2");
    expect(afterWithdrawal.refused).toEqual(["req-2"]);

    /* UNIT_BOUNDARY_DESCRIPTION: and the delivered request stays exempt when a
     * second, never-posted card holds it too. */
    const twoCards = ownerRequestsHarness(
      new Map([
        ["card-dm", drawing({})],
        [
          "card-other",
          drawing({
            id: "card-other",
            dmChannel: null,
            postedAt: null,
            sealedAt: null,
          }),
        ],
      ]),
      [
        { cardId: "card-dm", requestId: "req-1" },
        { cardId: "card-other", requestId: "req-1" },
      ],
    );
    await twoCards.ownerRequests.place("req-1");
    expect(twoCards.refused).toEqual([]);
  });

  /* TEST_SCENARIO: the sweep finds a withdrawn drawing with no message while the
   * owner has a link in its workspace and Slack would accept a post; it posts
   * nothing, so the card never reappears in a DM after the Disconnect. */
  it("is never posted again by the sweep", async () => {
    const harness = ownerRequestsHarness(
      new Map([
        ["card-dm", drawing({ createdAt: new Date(Date.now() - 10 * 60_000) })],
      ]),
      [{ cardId: "card-dm", requestId: "req-1" }],
      { messageScope: true },
    );
    await harness.ownerRequests.sweep();
    expect(harness.posts).toEqual([]);
  });
});
