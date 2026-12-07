// TEST_OVERVIEW: The Home tab the platform draws in Slack, and the web app's
// TEST_OVERVIEW: addresses a Slack answer carries: who the page shows, what it
// TEST_OVERVIEW: links, and that a read it cannot answer draws nothing.
import { describe, expect, it } from "vitest";
import {
  ownerLinkedIn,
  slackDmHello,
} from "../../modules/channels/domain/slack-dm-bridge.js";
import { slackHomeView } from "../../modules/channels/domain/slack-home.js";
import {
  slackTurnContract,
  slackWebLinkSentences,
} from "../../modules/channels/infrastructure/slack-turn-copy.js";
import type { SlackOAuthPending } from "../../modules/channels/infrastructure/slack.js";
import { configureLogger } from "../../core/logger.js";
import { createMemoryTtlStore } from "../../core/ttl-store.js";
import { slackWorkerHarness } from "../helpers/slack-worker.js";

const PERSON = "U0PERSON";
const TEAM = "T0TEAM";
const OTHER_TEAM = "T0OTHER";
const OWNER = "kc|owner-1";
const DM = `D-${PERSON}`;

function harness(
  opts: {
    ownerLinks?: Record<string, string | null>;
    ownedAgents?: { id: string; name: string }[];
  } = {},
) {
  const minted: SlackOAuthPending[] = [];
  const flows = createMemoryTtlStore<SlackOAuthPending>(600_000);
  const h = slackWorkerHarness({
    agentNames: { "agent-1": "Dammy" },
    ownedAgents: opts.ownedAgents ?? [],
    slackOwnerIn: async (teamId) => opts.ownerLinks?.[teamId] ?? null,
    pendingOAuthFlows: {
      ...flows,
      set: async (key, value) => {
        minted.push(value);
        await flows.set(key, value);
      },
    },
  });
  return {
    ...h,
    minted,
    page: () => JSON.stringify(h.gw.readHomeViews().at(-1)?.view ?? null),
  };
}

describe("the Home tab of a person this workspace has no link for", () => {
  // TEST_SCENARIO: AC-44 — the page welcomes them and offers the very sign-in the DM offers, minted for that person and their own DM here; nothing else on the page claims anything is connected.
  it("welcomes them and offers Get started", async () => {
    const h = harness();
    await h.worker.connect();
    await h.gw.fireHomeOpened({ teamId: TEAM, userId: PERSON });

    expect(h.gw.readHomeViews()).toHaveLength(1);
    expect(h.page()).toContain("Welcome to DAM");
    expect(h.page()).toContain("Get started");
    expect(h.page()).not.toContain("Your agents");
    expect(h.minted).toEqual([
      expect.objectContaining({
        intent: "onboard",
        slackUserId: PERSON,
        channelId: DM,
        teamId: TEAM,
      }),
    ]);
  });
});

describe("the Home tab of a linked person", () => {
  const linked = { [TEAM]: OWNER };

  // TEST_SCENARIO: AC-45 — every agent of theirs is a line naming it and linking its page in the web app.
  it("lists their agents, each linked to its page", async () => {
    const h = harness({
      ownerLinks: linked,
      ownedAgents: [
        { id: "agent-1", name: "Dammy" },
        { id: "agent-2", name: "Helper" },
      ],
    });
    await h.worker.connect();
    await h.gw.fireHomeOpened({ teamId: TEAM, userId: PERSON });

    expect(h.page()).toContain("Your agents");
    expect(h.page()).toContain("http://ui/sandboxes/agent-1/setup|Dammy");
    expect(h.page()).toContain("http://ui/sandboxes/agent-2/setup|Helper");
  });

  // TEST_SCENARIO: AC-46 — the page carries the getting-started steps and the two web-app pages they need, Settings and Connections.
  it("shows the tips and the web app's pages", async () => {
    const h = harness({
      ownerLinks: linked,
      ownedAgents: [{ id: "agent-1", name: "Dammy" }],
    });
    await h.worker.connect();
    await h.gw.fireHomeOpened({ teamId: TEAM, userId: PERSON });

    expect(h.page()).toContain("Getting started");
    expect(h.page()).toContain("http://ui/settings|Settings");
    expect(h.page()).toContain("http://ui/settings/connections|Connections");
    expect(h.page()).toContain("Never send a password, token or key here");
  });

  // TEST_SCENARIO: AC-45 — the link decides per workspace: the same Slack id is drawn per the workspace it was opened in, and a legacy link that recorded no workspace names nobody while two installs are served.
  it("draws each workspace from its own link", async () => {
    const h = harness({
      ownerLinks: { [TEAM]: OWNER, [OTHER_TEAM]: null },
      ownedAgents: [{ id: "agent-1", name: "Dammy" }],
    });
    await h.worker.connect();
    await h.gw.fireHomeOpened({ teamId: TEAM, userId: PERSON });
    expect(h.page()).toContain("Your agents");

    await h.gw.fireHomeOpened({ teamId: OTHER_TEAM, userId: PERSON });
    expect(h.page()).toContain("Welcome to DAM");
    expect(h.page()).not.toContain("Your agents");

    const legacy = { keycloakSub: OWNER, teamId: null };
    expect(ownerLinkedIn(legacy, TEAM, [TEAM, OTHER_TEAM])).toBeNull();
    expect(ownerLinkedIn(legacy, TEAM, [TEAM])).toBe(OWNER);
    expect(ownerLinkedIn(legacy, OTHER_TEAM, [TEAM])).toBeNull();
    expect(
      ownerLinkedIn({ keycloakSub: OWNER, teamId: OTHER_TEAM }, TEAM, [TEAM]),
    ).toBeNull();
    expect(ownerLinkedIn(null, TEAM, [TEAM])).toBeNull();
  });

  // TEST_SCENARIO: a read that could not answer draws nothing, and the app's own Home tab setting is the one refusal that is expected: it is noted once per workspace rather than on every open.
  it("draws nothing on an indeterminate read and tolerates a tab that is off", async () => {
    let broken = true;
    const h = slackWorkerHarness({
      slackOwnerIn: async () => {
        if (broken) throw new Error("directory down");
        return OWNER;
      },
    });
    await h.worker.connect();
    await h.gw.fireHomeOpened({ teamId: TEAM, userId: PERSON });
    expect(h.gw.readHomeViews()).toEqual([]);

    const lines: string[] = [];
    configureLogger({ level: "debug", write: (line) => lines.push(line) });
    broken = false;
    h.gw.refuseHome("not_enabled");
    await h.gw.fireHomeOpened({ teamId: TEAM, userId: PERSON });
    await h.gw.fireHomeOpened({ teamId: TEAM, userId: PERSON });
    configureLogger({ level: "error", write: () => {} });

    expect(h.gw.readHomeViews()).toEqual([]);
    expect(
      lines.filter((line) =>
        String(JSON.parse(line).msg).startsWith("slack.home.off_in_slack_app"),
      ),
    ).toHaveLength(1);
  });
});

describe("the Home page itself", () => {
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
    const page = JSON.stringify(view);
    expect(page).toContain("…and 1 more in <http://ui/|your agent list>.");
    expect(page).not.toContain("the twenty-first");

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

  // TEST_SCENARIO: AC-50 — the addresses reach the prompt of a real Slack turn, so the agent links the page instead of naming a screen.
  it("reaches the prompt of a Slack turn", async () => {
    const h = slackWorkerHarness({
      channels: [{ id: "C1", name: "team", botIsMember: true }],
    });
    await h.worker.connect();
    await h.gw.fireMention({
      user: PERSON,
      channel: "C1",
      teamId: TEAM,
      ts: "1.1",
      text: "<@U-BOT> add a GitHub connection",
    });

    expect(JSON.stringify(h.prompts[0])).toContain(
      "http://ui/settings/connections",
    );
    expect(JSON.stringify(h.prompts[0])).toContain(
      "http://ui/settings/api-keys",
    );
  });
});
