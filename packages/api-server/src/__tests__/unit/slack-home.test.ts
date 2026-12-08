// TEST_OVERVIEW: The Home tab the platform draws in Slack, and the web app's
// TEST_OVERVIEW: addresses a Slack answer carries: who the page shows, what it
// TEST_OVERVIEW: links, and what it draws when it cannot build the page.
import { describe, expect, it } from "vitest";
import {
  ownerLinkedIn,
  slackDmHello,
} from "../../modules/channels/domain/slack-dm-bridge.js";
import {
  HOME_DISCONNECT_ACTION,
  slackHomeUnavailableView,
  slackHomeView,
} from "../../modules/channels/domain/slack-home.js";
import { homeActionOf } from "../../modules/channels/infrastructure/bolt-slack-gateway.js";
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
 * both read it: the bindings of one workspace's conversations, the person's link
 * to this workspace and the mark that keeps anything from pairing them back. The
 * store below models the transaction the database owns, which the real-Postgres
 * check exercises. */
function disconnectWorld(
  bindings: { agentId: string; owner: string; slackChannelId: string }[] = [],
) {
  return {
    links: new Map([[VIEWER_A, OWNER_A]]),
    bindings: bindings.map((binding) => ({ teamId: TEAM, ...binding })),
    optOuts: new Set<string>(),
    calls: [] as {
      teamId: string;
      slackUserId: string;
      dmChannelId: string;
      ownerSub: string;
    }[],
  };
}

const DM = `D-${VIEWER_A}`;

function disconnectHarness(world: ReturnType<typeof disconnectWorld>) {
  const h = slackWorkerHarness({
    agentNames: { "agent-1": "Dammy", "agent-2": "Helper" },
    slackOwnerIn: async (_teamId, slackUserId) =>
      world.links.get(slackUserId) ?? null,
    ownedAgentNames: async () => [
      { id: "agent-1", name: "Dammy" },
      { id: "agent-2", name: "Helper" },
    ],
    dmBridges: {
      blocks: async () => false,
      releaseInChat: async () => "none" as const,
      pendingInChat: async () => [],
      closedFor: async () => [],
      homeDisconnect: {
        connected: async (teamId, dmChannelId) =>
          world.bindings.some(
            (binding) =>
              binding.teamId === teamId &&
              binding.slackChannelId === dmChannelId,
          ),
        disconnect: async (input) => {
          world.calls.push(input);
          world.bindings = world.bindings.filter(
            (binding) =>
              binding.teamId !== input.teamId ||
              binding.slackChannelId !== input.dmChannelId,
          );
          world.links.delete(input.slackUserId);
          world.optOuts.add(`${input.teamId}|${input.slackUserId}`);
        },
      },
    },
    deps: {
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
  return { ...h, page, ephemerals };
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
    expect(world.optOuts.has(`${TEAM}|${VIEWER_A}`)).toBe(true);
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
    expect(unlinked.calls).toEqual([]);
    expect(unlinked.bindings).toHaveLength(1);
    expect(unlinked.optOuts.size).toBe(0);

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
