// TEST_OVERVIEW: the Connections service holds every grant of Connections to what its granting principal holds, where the grants are written. An Agent that acts grants only a Connection it holds itself, with its own tool access, and brings only the hosts it reaches. A person's API key grants a sub-agent only what that sub-agent's parent holds. Only a person signed in grants without that boundary, and only a person signed in gives any Agent a Slack Connection. An Agent takes any Connection back from its sub-agent, whoever granted it, a last model provider too, and any key takes back a grant that limits Slack channels.
import { describe, expect, it } from "vitest";
import type { Connection, GrantToolAccess } from "api-server-api";
import { buildCatalog } from "../../modules/connections/domain/catalog.js";
import { createConnectionTemplateRegistry } from "../../modules/connections/domain/connection-template.js";
import type {
  GrantCheck,
  HostAllow,
} from "../../modules/connections/domain/grant-escalation.js";
import type { FanOutPort } from "../../modules/connections/services/contribution-fanout.js";
import type { XactLock } from "../../core/xact-lock.js";
import {
  newConnectionsStore,
  serviceHarness,
} from "../helpers/connections-service.js";

const templates = createConnectionTemplateRegistry(buildCatalog());

const OWNER = "ada";
const BUILDER = "builder";
const TESTER = "tester";
const SCRATCH = "scratch";

const READ_ONLY: GrantToolAccess = {
  read: "allow",
  write: "block",
  overrides: {},
};
const ALLOW_ALL: GrantToolAccess = {
  read: "allow",
  write: "allow",
  overrides: {},
};

function keyFor(id: string, host: string): Connection {
  return {
    id,
    ownerId: OWNER,
    templateId: "custom-header",
    name: id,
    inputs: {},
    auth: { kind: "none" },
    contributions: [
      {
        kind: "egress-inject",
        host,
        headerName: "X-API-Key",
        valueFormat: "{value}",
      },
    ],
  };
}

function provider(id: string, templateId: string): Connection {
  const template = buildCatalog().find((t) => t.id === templateId);
  if (!template) throw new Error(`${templateId} missing from catalog`);
  return {
    id,
    ownerId: OWNER,
    templateId,
    name: id,
    inputs: {},
    auth: { kind: "none" },
    contributions: [...template.contributions],
  };
}

function notesMcp(): Connection {
  return {
    id: "notes",
    ownerId: OWNER,
    templateId: "custom-mcp-none",
    name: "notes",
    inputs: {},
    auth: {
      kind: "header",
      valueRef: { storeId: "test", path: "secret-of-notes", field: "value" },
      headerName: "Authorization",
      valueFormat: "Bearer {value}",
    },
    contributions: [
      {
        kind: "egress-inject",
        host: "notes.example.com",
        headerName: "Authorization",
        valueFormat: "Bearer {value}",
      },
      {
        kind: "mcp-entry",
        name: "notes",
        url: "https://notes.example.com/mcp",
      },
    ],
  };
}

const weather = keyFor("weather", "api.weather.test");
const news = keyFor("news", "api.news.test");
const slack = provider("slack", "slack");
const slackBot = keyFor("slack-bot", "slack.com");
const modelA = provider("model-a", "ibm-litellm");
const modelB = provider("model-b", "curve-bender");

type Who =
  "builder" | "builder, flagged signed in" | "ada's key" | "ada signed in";
type Sync = Parameters<FanOutPort["syncEgressHosts"]>[0];

/* TEST_OVERVIEW: one account: `builder` is an Agent of ada's, `tester` is builder's sub-agent, `scratch` is another Agent of ada's with no parent. The store is shared, so a request by one caller is read back by any other. */
function world(
  opts: {
    reaches?: (agentId: string, allow: HostAllow) => boolean;
    lock?: XactLock;
  } = {},
) {
  const store = newConnectionsStore();
  for (const c of [weather, news, slack, slackBot, modelA, modelB, notesMcp()])
    store.rows.set(c.id, c);
  store.secrets.set("secret-of-notes", {
    fields: { value: "notes-key" },
    annotations: {},
    purpose: "connection",
  });
  const synced: Sync[] = [];
  const parents: Record<string, string> = { [TESTER]: BUILDER };
  const grantCheckBy = (principal: GrantCheck["principal"]): GrantCheck => ({
    principal,
    parentOf: async (agentId) => parents[agentId] ?? null,
    reaches: async (agentId) => (allow) =>
      opts.reaches?.(agentId, allow) ?? true,
  });
  const as = (who: Who) =>
    serviceHarness({
      templates,
      brandName: "Platform",
      ownerId: OWNER,
      store,
      signedIn: who === "ada signed in" || who === "builder, flagged signed in",
      parentOf: async (agentId) => parents[agentId] ?? null,
      grantCheck: grantCheckBy(
        who === "builder" || who === "builder, flagged signed in"
          ? { kind: "agent", id: BUILDER }
          : { kind: "user", id: OWNER },
      ),
      fanOutSync: async (input) => void synced.push(input),
      ...(opts.lock ? { lock: opts.lock } : {}),
    }).svc;
  const hold = (
    agentId: string,
    connectionId: string,
    over: {
      toolAccess?: GrantToolAccess;
      channels?: string[];
    } = {},
  ) => {
    const key = `${connectionId}|${agentId}`;
    store.grants.add(key);
    store.grantAccess.set(key, over.toolAccess ?? null);
    store.grantChannels.set(key, over.channels ?? null);
  };
  const heldBy = (agentId: string) =>
    [...store.grants]
      .filter((key) => key.endsWith(`|${agentId}`))
      .map((key) => key.split("|")[0]!)
      .sort();
  return { store, as, hold, heldBy, synced };
}

describe("an Agent grants its sub-agent a Connection", () => {
  // TEST_SCENARIO: builder holds the Connection and grants it to its sub-agent
  it("grants one it holds", async () => {
    const w = world();
    w.hold(BUILDER, "weather");

    await w
      .as("builder")
      .updateAgentConnections(TESTER, { grant: ["weather"], revoke: [] });

    expect(w.heldBy(TESTER)).toEqual(["weather"]);
  });

  // TEST_SCENARIO: the owner owns the Connection, but builder does not hold it
  it("refuses one it does not hold, and says who can grant it", async () => {
    const w = world();
    w.hold(BUILDER, "weather");

    await expect(
      w
        .as("builder")
        .updateAgentConnections(TESTER, { grant: ["news"], revoke: [] }),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message:
        'An agent grants only a connection it holds, and a sub-agent holds only connections its parent holds. builder does not hold "news"; the owner, signed in, grants it to builder first.',
    });

    expect(w.heldBy(TESTER)).toEqual([]);
  });

  // TEST_SCENARIO: a set names one Connection builder holds and one it does not; a set is written whole or not at all
  it("grants nothing of a set when one Connection in it is not held", async () => {
    const w = world();
    w.hold(BUILDER, "weather");

    await expect(
      w.as("builder").setAgentConnections(TESTER, ["weather", "news"]),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    expect(w.heldBy(TESTER)).toEqual([]);
    expect(w.synced).toEqual([]);
  });

  // TEST_SCENARIO: builder's grant blocks tools that write, which is stricter than what a new grant starts with
  it("grants it with the tool access of its own grant", async () => {
    const w = world();
    w.hold(BUILDER, "notes", { toolAccess: READ_ONLY });

    await w
      .as("builder")
      .updateAgentConnections(TESTER, { grant: ["notes"], revoke: [] });

    expect(w.store.grantAccess.get(`notes|${TESTER}`)).toEqual(READ_ONLY);
  });

  // TEST_SCENARIO: the owner tightens builder's grant after the grant was prepared and before it is written; the access written is the one read under the grant lock
  it("writes the tool access its grant has when the grant is written", async () => {
    const tighten: { now: (() => void) | null } = { now: null };
    const lock: XactLock = async (key, fn) => {
      if (key === `agent:connections:${TESTER}`) tighten.now?.();
      return fn();
    };
    const w = world({ lock });
    w.hold(BUILDER, "notes", { toolAccess: ALLOW_ALL });
    tighten.now = () => w.store.grantAccess.set(`notes|${BUILDER}`, READ_ONLY);

    await w
      .as("builder")
      .updateAgentConnections(TESTER, { grant: ["notes"], revoke: [] });

    expect(w.store.grantAccess.get(`notes|${TESTER}`)).toEqual(READ_ONLY);
  });

  // TEST_SCENARIO: the owner takes the Connection from builder after the grant passed its first check and before it is written
  it("refuses a Connection its granting principal lost before it was written", async () => {
    const lose: { now: (() => void) | null } = { now: null };
    const lock: XactLock = async (key, fn) => {
      if (key === `agent:connections:${TESTER}`) lose.now?.();
      return fn();
    };
    const w = world({ lock });
    w.hold(BUILDER, "weather");
    lose.now = () => w.store.grants.delete(`weather|${BUILDER}`);

    await expect(
      w
        .as("builder")
        .updateAgentConnections(TESTER, { grant: ["weather"], revoke: [] }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    expect(w.heldBy(TESTER)).toEqual([]);
  });

  // TEST_SCENARIO: builder grants to an Agent that is not its sub-agent; the access check refuses that before the service, and the service still holds the grant to what builder holds
  it("is held to what it holds whoever it grants to", async () => {
    const w = world();
    w.hold(BUILDER, "weather");

    await expect(
      w
        .as("builder")
        .updateAgentConnections(SCRATCH, { grant: ["news"], revoke: [] }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    expect(w.heldBy(SCRATCH)).toEqual([]);
  });
});

describe("the hosts a given Connection brings", () => {
  const allowOf = (host: string): HostAllow => ({
    host,
    method: "*",
    pathPattern: "*",
  });

  // TEST_SCENARIO: builder's own network rules do not let the weather host through; the grant's rules are recorded as builder's and that host is kept out
  it("keeps out a host the granting principal does not reach", async () => {
    const w = world({
      reaches: (agentId, allow) =>
        !(agentId === BUILDER && allow.host === "api.weather.test"),
    });
    w.hold(BUILDER, "weather");
    w.hold(BUILDER, "news");

    await w.as("builder").setAgentConnections(TESTER, ["weather", "news"]);

    const sync = w.synced.at(-1)!;
    expect(sync.decidedBy).toBe(BUILDER);
    expect(sync.keepOut?.("weather", allowOf("api.weather.test"))).toBe(true);
    expect(sync.keepOut?.("news", allowOf("api.news.test"))).toBe(false);
  });

  // TEST_SCENARIO: the sub-agent already holds a Connection from the owner when builder grants another; the check speaks only for what this grant adds
  it("decides only the Connections this grant adds", async () => {
    const w = world({ reaches: () => false });
    w.hold(TESTER, "news");
    w.hold(BUILDER, "weather");

    await w
      .as("builder")
      .updateAgentConnections(TESTER, { grant: ["weather"], revoke: [] });

    const sync = w.synced.at(-1)!;
    expect(sync.keepOut?.("weather", allowOf("api.weather.test"))).toBe(true);
    expect(sync.keepOut?.("news", allowOf("api.news.test"))).toBe(false);
  });

  // TEST_SCENARIO: the reach asked is the granting principal's, never the sub-agent's own
  it("asks the reach of the granting principal", async () => {
    const asked: string[] = [];
    const w = world({
      reaches: (agentId) => {
        asked.push(agentId);
        return true;
      },
    });
    w.hold(BUILDER, "weather");

    await w
      .as("builder")
      .updateAgentConnections(TESTER, { grant: ["weather"], revoke: [] });
    w.synced.at(-1)!.keepOut?.("weather", allowOf("api.weather.test"));

    expect(asked).toEqual([BUILDER]);
  });

  // TEST_SCENARIO: the owner, signed in, grants a Connection to an Agent with no parent; nothing bounds the hosts it brings, and the rules are the owner's
  it("is every host when the owner grants, signed in", async () => {
    const w = world({ reaches: () => false });

    await w
      .as("ada signed in")
      .updateAgentConnections(SCRATCH, { grant: ["weather"], revoke: [] });

    const sync = w.synced.at(-1)!;
    expect(sync.decidedBy).toBe(OWNER);
    expect(sync.keepOut).toBeUndefined();
  });
});

describe("an Agent takes a Connection back from its sub-agent", () => {
  // TEST_SCENARIO: the sub-agent holds a Connection builder does not hold and never granted, as when the owner granted it; builder takes it all the same, since taking only narrows what the sub-agent reaches
  it("takes any Connection, whoever granted it", async () => {
    const w = world();
    w.hold(TESTER, "model-a");
    w.hold(TESTER, "news");

    await w
      .as("builder")
      .updateAgentConnections(TESTER, { grant: [], revoke: ["news"] });

    expect(w.heldBy(TESTER)).toEqual(["model-a"]);
  });

  // TEST_SCENARIO: builder writes a whole set that leaves out a Connection the sub-agent holds and builder does not; the set is written, and the Connection left out is taken
  it("takes what a whole set leaves out", async () => {
    const w = world();
    w.hold(BUILDER, "weather");
    w.hold(TESTER, "news");

    await w.as("builder").setAgentConnections(TESTER, ["weather"]);

    expect(w.heldBy(TESTER)).toEqual(["weather"]);
  });

  // TEST_SCENARIO: a whole set that keeps a Connection the sub-agent already holds grants nothing new, so builder need not hold that Connection
  it("keeps what the sub-agent holds without holding it itself", async () => {
    const w = world();
    w.hold(TESTER, "model-a");
    w.hold(TESTER, "news");

    await w.as("builder").setAgentConnections(TESTER, ["news", "model-a"]);

    expect(w.heldBy(TESTER)).toEqual(["model-a", "news"]);
  });

  // TEST_SCENARIO: builder takes the sub-agent's only model provider; nothing refuses it, and the sub-agent is left with none
  it("takes the last model provider", async () => {
    const w = world();
    w.hold(TESTER, "model-a");
    w.hold(TESTER, "weather");

    await w
      .as("builder")
      .updateAgentConnections(TESTER, { grant: [], revoke: ["model-a"] });

    expect(w.heldBy(TESTER)).toEqual(["weather"]);
  });

  // TEST_SCENARIO: a whole set that leaves out the only model provider is written as given
  it("writes a whole set that drops the last model provider", async () => {
    const w = world();
    w.hold(BUILDER, "weather");
    w.hold(TESTER, "model-a");

    await w.as("builder").setAgentConnections(TESTER, ["weather"]);

    expect(w.heldBy(TESTER)).toEqual(["weather"]);
  });

  // TEST_SCENARIO: the sub-agent holds two providers; taking one leaves the other
  it("takes a model provider when another stays", async () => {
    const w = world();
    w.hold(TESTER, "model-a");
    w.hold(TESTER, "model-b");

    await w
      .as("builder")
      .updateAgentConnections(TESTER, { grant: [], revoke: ["model-a"] });

    expect(w.heldBy(TESTER)).toEqual(["model-b"]);
  });
});

describe("a person grants a sub-agent a Connection", () => {
  // TEST_SCENARIO: an API key of the owner's, which a script or an Agent may hold, names a Connection the sub-agent's parent does not hold
  it("is held to the parent's Connections when acting through an API key", async () => {
    const w = world();
    w.hold(BUILDER, "weather");

    await expect(
      w
        .as("ada's key")
        .updateAgentConnections(TESTER, { grant: ["news"], revoke: [] }),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message:
        'An agent grants only a connection it holds, and a sub-agent holds only connections its parent holds. builder does not hold "news"; the owner, signed in, grants it to builder first.',
    });
    await w
      .as("ada's key")
      .updateAgentConnections(TESTER, { grant: ["weather"], revoke: [] });

    expect(w.heldBy(TESTER)).toEqual(["weather"]);
  });

  // TEST_SCENARIO: the same API key on an Agent with no parent grants what the owner owns, as it always has
  it("is held to nothing on an Agent with no parent", async () => {
    const w = world();

    await w
      .as("ada's key")
      .updateAgentConnections(SCRATCH, { grant: ["news"], revoke: [] });

    expect(w.heldBy(SCRATCH)).toEqual(["news"]);
  });

  // TEST_SCENARIO: the owner, signed in, names a Connection the sub-agent's parent does not hold, then one it holds
  it("is held to the parent's Connections when signed in too", async () => {
    const w = world();
    w.hold(BUILDER, "weather");

    await expect(
      w
        .as("ada signed in")
        .updateAgentConnections(TESTER, { grant: ["news"], revoke: [] }),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message:
        'An agent grants only a connection it holds, and a sub-agent holds only connections its parent holds. builder does not hold "news"; the owner, signed in, grants it to builder first.',
    });
    await w
      .as("ada signed in")
      .updateAgentConnections(TESTER, { grant: ["weather"], revoke: [] });

    expect(w.heldBy(TESTER)).toEqual(["weather"]);
  });

  // TEST_SCENARIO: a person's API key removes a sub-agent's Connections, the last model provider included
  it("takes any Connection back through an API key, a last model provider too", async () => {
    const w = world();
    w.hold(TESTER, "model-a");
    w.hold(TESTER, "news");

    await w.as("ada's key").updateAgentConnections(TESTER, {
      grant: [],
      revoke: ["model-a", "news"],
    });

    expect(w.heldBy(TESTER)).toEqual([]);
  });
});

describe("who gives a Slack Connection", () => {
  const SIGNED_IN_ONLY = (name: string) => ({
    code: "FORBIDDEN",
    message: `Only a person signed in gives a Slack connection, "${name}" included.`,
  });

  // TEST_SCENARIO: a person's API key, which a script or an Agent may hold, gives a Slack Account to an Agent with no parent, whether another grant of it carries a channel limit or none does
  it.each([
    ["with no limit anywhere", undefined],
    ["while another grant limits it", ["C1"]],
  ])("refuses a key giving a top-level Agent Slack %s", async (_, channels) => {
    const w = world();
    if (channels) w.hold(BUILDER, "slack", { channels });

    await expect(
      w
        .as("ada's key")
        .updateAgentConnections(SCRATCH, { grant: ["slack"], revoke: [] }),
    ).rejects.toMatchObject(SIGNED_IN_ONLY("slack"));
    await expect(
      w.as("ada's key").setAgentConnections(SCRATCH, ["weather", "slack"]),
    ).rejects.toMatchObject(SIGNED_IN_ONLY("slack"));

    expect(w.heldBy(SCRATCH)).toEqual([]);
  });

  // TEST_SCENARIO: builder holds a Slack Account, with a channel limit or with none, and gives it with its own key to its sub-agent or to another Agent; an Agent's key is never signed in, so a parent gives no Slack either
  it.each([
    ["with no limit, to its sub-agent", {}, TESTER],
    ["limited to one channel, to its sub-agent", { channels: ["C1"] }, TESTER],
    ["with no limit, to an Agent with no parent", {}, SCRATCH],
  ])(
    "refuses builder giving the Slack Account it holds %s",
    async (_, limit, target) => {
      const w = world();
      w.hold(BUILDER, "slack", limit);

      await expect(
        w
          .as("builder")
          .updateAgentConnections(target, { grant: ["slack"], revoke: [] }),
      ).rejects.toMatchObject(SIGNED_IN_ONLY("slack"));

      expect(w.heldBy(target)).toEqual([]);
    },
  );

  // TEST_SCENARIO: an Agent's request flagged signed in by mistake is still an Agent's, as the grant boundary reads it, so the flag gives it no Slack
  it("refuses an Agent whose request is flagged signed in", async () => {
    const w = world();
    w.hold(BUILDER, "slack");

    await expect(
      w
        .as("builder, flagged signed in")
        .updateAgentConnections(TESTER, { grant: ["slack"], revoke: [] }),
    ).rejects.toMatchObject(SIGNED_IN_ONLY("slack"));

    expect(w.heldBy(TESTER)).toEqual([]);
  });

  // TEST_SCENARIO: a header-only bot token on another template reaches the same Slack host, so it is a Slack Connection too, from a key and from a parent alike
  it("refuses another Connection that sends a credential to Slack", async () => {
    const w = world();
    w.hold(BUILDER, "slack-bot");

    await expect(
      w.as("ada's key").setAgentConnections(SCRATCH, ["slack-bot"]),
    ).rejects.toMatchObject(SIGNED_IN_ONLY("slack-bot"));
    await expect(
      w.as("builder").setAgentConnections(TESTER, ["slack-bot"]),
    ).rejects.toMatchObject(SIGNED_IN_ONLY("slack-bot"));

    expect(w.heldBy(SCRATCH)).toEqual([]);
    expect(w.heldBy(TESTER)).toEqual([]);
  });

  // TEST_SCENARIO: the same key and the same parent still give a Connection that does not reach Slack
  it("grants a key and a parent every other Connection", async () => {
    const w = world();
    w.hold(BUILDER, "weather");

    await w
      .as("ada's key")
      .updateAgentConnections(SCRATCH, { grant: ["news"], revoke: [] });
    await w
      .as("builder")
      .updateAgentConnections(TESTER, { grant: ["weather"], revoke: [] });

    expect(w.heldBy(SCRATCH)).toEqual(["news"]);
    expect(w.heldBy(TESTER)).toEqual(["weather"]);
  });

  // TEST_SCENARIO: the owner, signed in, gives the Slack Account and the bot token to a top-level Agent, and to a sub-agent whose parent holds both
  it("lets the owner, signed in, give Slack to any Agent", async () => {
    const w = world();
    w.hold(BUILDER, "slack");
    w.hold(BUILDER, "slack-bot");

    await w
      .as("ada signed in")
      .updateAgentConnections(SCRATCH, { grant: ["slack"], revoke: [] });
    await w
      .as("ada signed in")
      .setAgentConnections(TESTER, ["slack", "slack-bot"]);

    expect(w.heldBy(SCRATCH)).toEqual(["slack"]);
    expect(w.heldBy(TESTER)).toEqual(["slack", "slack-bot"]);
  });

  // TEST_SCENARIO: a create names a Slack Account; the check of the set before the Agent exists refuses a key, so the create leaves nothing behind, and lets the owner signed in through
  it("refuses a key before an Agent is made with Slack", async () => {
    const w = world();

    await expect(
      w.as("ada's key").validateGrantSet(["weather", "slack"]),
    ).rejects.toMatchObject(SIGNED_IN_ONLY("slack"));
    await expect(
      w.as("ada's key").validateGrantSet(["weather"]),
    ).resolves.toBeUndefined();
    await expect(
      w.as("ada signed in").validateGrantSet(["slack"]),
    ).resolves.toBeUndefined();
  });

  // TEST_SCENARIO: a key and a parent take back a grant that limits Slack channels: the limit cannot be lifted by giving the Slack Account again, so taking it is never refused
  it("lets a key and a parent take back a channel-limited grant", async () => {
    const w = world();
    w.hold(SCRATCH, "slack", { channels: ["C1"] });
    w.hold(SCRATCH, "weather");
    w.hold(TESTER, "slack", { channels: ["C1"] });

    await w.as("ada's key").setAgentConnections(SCRATCH, ["weather"]);
    await w
      .as("builder")
      .updateAgentConnections(TESTER, { grant: [], revoke: ["slack"] });

    expect(w.heldBy(SCRATCH)).toEqual(["weather"]);
    expect(w.heldBy(TESTER)).toEqual([]);
  });
});
