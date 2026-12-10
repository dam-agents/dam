// TEST_OVERVIEW: the Slack channels one Agent may read through its grant. Only the Connection's owner sets them, only on a Connection whose requests the gateway reads and whose Template names the tools reading one channel, and a set checks every id against the channels the account can read. A set keeps what it wrote: a later tool mode or tool access changes the rules but never lifts the limit. A grant reads its channels back with the Agent's Connections, a duplicate id is written once, private channels are picked like public ones, and null clears the limit. Setting a limit on an Agent that does not hold the Connection grants it with the limit in one write, while clearing one it does not hold is refused. Only a person signed in can take a limit away, by revoking the grant or deleting the Connection. The owner reads the channels to pick from with the Connection's own user token.
import { describe, expect, it } from "vitest";
import type { Connection } from "api-server-api";
import { buildCatalog } from "../../modules/connections/domain/catalog.js";
import {
  createConnectionTemplateRegistry,
  type ConnectionTemplate,
} from "../../modules/connections/domain/connection-template.js";
import type { SlackChannelLister } from "../../modules/connections/domain/slack-channels.js";
import {
  fakeSlackChannelLister,
  serviceHarness,
  type ConnectionsStore,
} from "../helpers/connections-service.js";

const credentials = {
  slack: { clientId: "slack-client", clientSecret: "shh" },
  github: { clientId: "Iv1.client", clientSecret: "shh" },
};

const templates = createConnectionTemplateRegistry(buildCatalog(credentials));

const GENERAL = "C0123456789";
const RANDOM = "C9876543210";
const PRIVATE = "G0123456789";
const GROUP_DM = "D0123456789";

const LISTED = [
  { id: GENERAL, name: "general", isPrivate: false },
  { id: PRIVATE, name: "secret-plans", isPrivate: true },
  { id: RANDOM, name: "random", isPrivate: false },
];

function harness(
  opts: {
    signedIn?: boolean;
    lister?: SlackChannelLister;
    truncated?: boolean;
    templates?: ReturnType<typeof createConnectionTemplateRegistry>;
    setGrantChannelsFails?: (connectionId: string, agentId: string) => boolean;
    isOwnedAgent?: (agentId: string) => Promise<boolean>;
    launchParents?: Record<string, string | null>;
    mirroredChildren?: (agentId: string) => Promise<string[]>;
    store?: ConnectionsStore;
  } = {},
) {
  return serviceHarness({
    parentOf: async () => null,
    ...(opts.store ? { store: opts.store } : {}),
    launchParentOf: async (agentId) => opts.launchParents?.[agentId] ?? null,
    signedIn: opts.signedIn,
    ...(opts.mirroredChildren
      ? { mirroredChildren: opts.mirroredChildren }
      : {}),
    ...(opts.isOwnedAgent ? { isOwnedAgent: opts.isOwnedAgent } : {}),
    templates: opts.templates ?? templates,
    brandName: "Platform",
    ...(opts.setGrantChannelsFails
      ? { setGrantChannelsFails: opts.setGrantChannelsFails }
      : {}),
    slackChannelLister:
      opts.lister ??
      fakeSlackChannelLister({
        ok: true,
        channels: LISTED,
        ...(opts.truncated ? { truncated: true } : {}),
      }),
  });
}

type Harness = ReturnType<typeof harness>;

async function connectSlack(
  h: Harness,
  name = "my-slack",
): Promise<Connection> {
  const id = await h.svc.createFromTemplate({
    templateId: "slack",
    authKind: "oauth",
    name,
  });
  return h.rows.get(id)!;
}

async function connectNotes(h: Harness): Promise<Connection> {
  const id = await h.svc.createFromTemplate({
    templateId: "custom-mcp-none",
    authKind: "none",
    name: "my-notes",
    url: "https://mcp.example.com/mcp",
    headerName: "X-Api-Key",
    value: "notes-key",
  });
  return h.rows.get(id)!;
}

async function channelsOf(
  h: Harness,
  agentId: string,
  connectionId: string,
): Promise<readonly string[] | undefined> {
  const listed = await h.svc.getAgentConnections(agentId);
  return listed.connections.find((c) => c.connectionId === connectionId)
    ?.channels;
}

function slackSecretPath(conn: Connection): string {
  if (conn.auth.kind !== "oauth") throw new Error("not an OAuth auth");
  return conn.auth.accessTokenRef.path;
}

function giveToken(h: Harness, conn: Connection): void {
  if (conn.auth.kind !== "oauth") throw new Error("not an OAuth auth");
  const path = conn.auth.accessTokenRef.path;
  const stored = h.secrets.get(path)!;
  h.secrets.set(path, {
    ...stored,
    fields: { ...stored.fields, access_token: "xoxp-real" },
  });
}

async function limitTo(
  h: Harness,
  agentId: string,
  conn: Connection,
  channels: string[],
): Promise<void> {
  giveToken(h, conn);
  await h.svc.setAgentConnections(agentId, [conn.id]);
  await h.svc.setGrantChannels({
    agentId,
    connectionId: conn.id,
    channels,
  });
}

describe("the channel reads of a Connection Template", () => {
  // TEST_SCENARIO: a channel limit names a tool and the argument that carries the channel, so every tool it names must also be a read tool, and the set of names is exactly the two Slack reads the Template holds: nothing else may be limited, and no read may be added to the limit by another template.
  it("names exactly the two Slack channel reads", () => {
    const slack = templates.get("slack")!;
    const reads = slack.toolAccess?.channelReads ?? {};
    expect(Object.keys(reads)).toEqual([
      "slack_read_channel",
      "slack_read_thread",
    ]);
    for (const tool of Object.keys(reads))
      expect(slack.toolAccess?.readTools).toContain(tool);
  });
});

describe("setting the channels of one grant", () => {
  // TEST_SCENARIO: the owner picks two channels for an Agent's Slack Account, one of them private, and names one twice. The grant stores each once, and the Agent's Connections say which ones they are so the app can show the pick.
  it("stores the picked channels on the grant", async () => {
    const h = harness();
    const slack = await connectSlack(h);
    await limitTo(h, "agent-1", slack, [GENERAL, PRIVATE, GENERAL]);
    expect(h.grantChannels.get(`${slack.id}|agent-1`)).toEqual([
      GENERAL,
      PRIVATE,
    ]);
    expect(await channelsOf(h, "agent-1", slack.id)).toEqual([
      GENERAL,
      PRIVATE,
    ]);
  });

  // TEST_SCENARIO: the owner changes the tool mode and the tool access after setting a limit. Both replace values of the grant, and neither may lift the limit: the channels stay until the owner clears them.
  it("keeps the channels through a new tool mode and tool access", async () => {
    const h = harness();
    const slack = await connectSlack(h);
    await limitTo(h, "agent-1", slack, [GENERAL]);

    await h.svc.setToolMode({ id: slack.id, mode: "allow-all" });
    expect(await channelsOf(h, "agent-1", slack.id)).toEqual([GENERAL]);

    await h.svc.setGrantToolAccess({
      agentId: "agent-1",
      connectionId: slack.id,
      access: { read: "allow", write: "allow", overrides: {} },
    });
    expect(await channelsOf(h, "agent-1", slack.id)).toEqual([GENERAL]);
    await h.svc.setToolMode({ id: slack.id, mode: "read-only" });
    expect(await channelsOf(h, "agent-1", slack.id)).toEqual([GENERAL]);
  });

  it("clears the limit with null", async () => {
    const h = harness();
    const slack = await connectSlack(h);
    await limitTo(h, "agent-1", slack, [GENERAL]);
    await h.svc.setGrantChannels({
      agentId: "agent-1",
      connectionId: slack.id,
      channels: null,
    });
    expect(h.grantChannels.get(`${slack.id}|agent-1`)).toBeNull();
    expect(await channelsOf(h, "agent-1", slack.id)).toBeUndefined();
  });

  // TEST_SCENARIO: the owner limits a Slack Account the Agent does not hold yet. The grant is written with the limit in one step, starting at the safe access the Template gives a new grant, so the Agent is held to the picked channels from its first call.
  it("grants the Connection with its limit", async () => {
    const h = harness();
    const slack = await connectSlack(h);
    giveToken(h, slack);
    await h.svc.setGrantChannels({
      agentId: "agent-1",
      connectionId: slack.id,
      channels: [GENERAL],
    });
    expect(h.grants.has(`${slack.id}|agent-1`)).toBe(true);
    expect(h.grantChannels.get(`${slack.id}|agent-1`)).toEqual([GENERAL]);
    expect(h.grantAccess.get(`${slack.id}|agent-1`)).toEqual({
      read: "allow",
      write: "block",
      overrides: {},
    });
    expect(await channelsOf(h, "agent-1", slack.id)).toEqual([GENERAL]);
  });

  // TEST_SCENARIO: a limit belongs to a Slack Account, and only one whose requests the gateway reads can be held to it: a Connection that reads no channels names nothing in its Template, and one with no Secret has no server the gateway can check. Both are refused before anything is written.
  it("refuses a Connection that cannot be limited", async () => {
    const h = harness();
    const notes = await connectNotes(h);
    await h.svc.setAgentConnections("agent-1", [notes.id]);
    await expect(
      h.svc.setGrantChannels({
        agentId: "agent-1",
        connectionId: notes.id,
        channels: [GENERAL],
      }),
    ).rejects.toThrow(/cannot be limited/);
    expect(h.grantChannels.get(`${notes.id}|agent-1`)).toBeNull();

    const openTemplates = createConnectionTemplateRegistry([
      ...buildCatalog(credentials),
      {
        id: "slack-no-secret",
        name: "Slack Account without a Secret",
        category: "app",
        isCustom: false,
        authKind: "none",
        contributions: [
          {
            kind: "mcp-entry",
            name: "slack",
            url: "https://mcp.slack.com/mcp",
          },
        ],
        toolAccess: {
          readTools: ["slack_read_channel"],
          channelReads: { slack_read_channel: "channel_id" },
        },
      } as ConnectionTemplate,
    ]);
    const open = harness({ templates: openTemplates });
    const id = await open.svc.createFromTemplate({
      templateId: "slack-no-secret",
      authKind: "none",
      name: "slack-without-secret",
    });
    await open.svc.setAgentConnections("agent-1", [id]);
    await expect(
      open.svc.setGrantChannels({
        agentId: "agent-1",
        connectionId: id,
        channels: [GENERAL],
      }),
    ).rejects.toThrow(/no MCP server/);
  });

  // TEST_SCENARIO: Slack lists the channels its owner can read, and a limit may name only those. A group DM's id, or one beyond a list Slack cut off, is not a channel the Agent could read, so the whole set is refused and the message counts the ids it could not find without naming them.
  it("refuses ids the account cannot read", async () => {
    const h = harness();
    const slack = await connectSlack(h);
    giveToken(h, slack);
    await expect(
      h.svc.setGrantChannels({
        agentId: "agent-1",
        connectionId: slack.id,
        channels: [GENERAL, GROUP_DM],
      }),
    ).rejects.toThrow(/cannot read 1 of the 2 channels picked/);
    expect(h.grantChannels.get(`${slack.id}|agent-1`)).toBeUndefined();

    const cut = harness({
      truncated: true,
      lister: fakeSlackChannelLister({
        ok: true,
        channels: LISTED.slice(0, 1),
        truncated: true,
      }),
    });
    const other = await connectSlack(cut);
    giveToken(cut, other);
    await expect(
      cut.svc.setGrantChannels({
        agentId: "agent-1",
        connectionId: other.id,
        channels: [GENERAL, RANDOM],
      }),
    ).rejects.toThrow(/cannot read 1 of the 2 channels picked/);
  });

  // TEST_SCENARIO: Slack refuses the list, because the token lost its scope or the app was removed. Nothing is written and the owner reads Slack's own error code.
  it("answers a refused list with a fixed reason", async () => {
    const h = harness({
      lister: fakeSlackChannelLister({ ok: false, reason: "missing_scope" }),
    });
    const slack = await connectSlack(h);
    giveToken(h, slack);
    await expect(
      h.svc.setGrantChannels({
        agentId: "agent-1",
        connectionId: slack.id,
        channels: [GENERAL],
      }),
    ).rejects.toThrow(/"missing_scope"/);
    expect(h.grantChannels.get(`${slack.id}|agent-1`)).toBeUndefined();
  });

  // TEST_SCENARIO: the grant can be written and taken away while the limit is on its way, so the limit is written on its own after the grant and a write that lands on no grant is refused. The owner never reads a limit that was not stored.
  it("refuses when the limit cannot be written after the grant", async () => {
    const h = harness({
      setGrantChannelsFails: (connectionId, agentId) => {
        h.grants.delete(`${connectionId}|${agentId}`);
        return true;
      },
    });
    const slack = await connectSlack(h);
    giveToken(h, slack);
    await expect(
      h.svc.setGrantChannels({
        agentId: "agent-1",
        connectionId: slack.id,
        channels: [GENERAL],
      }),
    ).rejects.toThrow(/not granted/);
    expect(h.grants.has(`${slack.id}|agent-1`)).toBe(false);
  });

  // TEST_SCENARIO: the Agent belongs to another owner, so a grant of this owner's Connection to it is not the owner's to write. The service refuses as it does for any grant set, before it reads or writes any grant, and nothing is stored.
  it("refuses an Agent the owner does not own", async () => {
    const h = harness({
      isOwnedAgent: async (agentId) => agentId === "agent-1",
    });
    const slack = await connectSlack(h);
    giveToken(h, slack);
    await expect(
      h.svc.setGrantChannels({
        agentId: "agent-other",
        connectionId: slack.id,
        channels: [GENERAL],
      }),
    ).rejects.toThrow(/agent not found/);
    expect(h.grants.has(`${slack.id}|agent-other`)).toBe(false);
    expect(h.grantChannels.get(`${slack.id}|agent-other`)).toBeUndefined();
  });

  // TEST_SCENARIO: an Agent that does not hold the Connection has no limit to clear, so clearing one is refused rather than silently granting the Connection without a limit.
  it("refuses to clear a limit on a Connection the Agent does not hold", async () => {
    const h = harness();
    const slack = await connectSlack(h);
    await expect(
      h.svc.setGrantChannels({
        agentId: "agent-1",
        connectionId: slack.id,
        channels: null,
      }),
    ).rejects.toThrow(/not granted/);
    expect(h.grants.has(`${slack.id}|agent-1`)).toBe(false);
  });
});

describe("taking a limit away", () => {
  // TEST_SCENARIO: an API key asks for the Agent's Connections, and the grant that limits its Slack channels is not in the set it names. A key must not lift a limit that way, so the write is refused before anything changes, and the same goes for deleting the Connection that carries it.
  it("refuses a key that revokes the grant or deletes the Connection", async () => {
    const h = harness({ signedIn: false });
    const slack = await connectSlack(h);
    await limitTo(h, "agent-1", slack, [GENERAL]);

    await expect(h.svc.setAgentConnections("agent-1", [])).rejects.toThrow(
      /Only a person signed in/,
    );
    await expect(
      h.svc.updateAgentConnections("agent-1", {
        grant: [],
        revoke: [slack.id],
      }),
    ).rejects.toThrow(/Only a person signed in/);
    await expect(h.svc.deleteConnection(slack.id)).rejects.toThrow(
      /Only a person signed in/,
    );

    expect(h.grants.has(`${slack.id}|agent-1`)).toBe(true);
    expect(h.grantChannels.get(`${slack.id}|agent-1`)).toEqual([GENERAL]);
    expect(h.rows.has(slack.id)).toBe(true);
    expect(h.secrets.has(slackSecretPath(slack))).toBe(true);
  });

  // TEST_SCENARIO: deleting the Agent would take its limited grant with it, after which a key could grant the Slack Account to anyone. A key is refused that delete; a person signed in, or a key deleting an Agent with no limited grant, goes through.
  it("refuses a key that deletes the Agent holding the limit", async () => {
    const h = harness({ signedIn: false });
    const slack = await connectSlack(h);
    await limitTo(h, "agent-1", slack, [GENERAL]);
    await expect(h.svc.refuseKeyDeletingLimitHolder("agent-1")).rejects.toThrow(
      /Only a person signed in can delete an agent/,
    );
    await expect(
      h.svc.refuseKeyDeletingLimitHolder("agent-2"),
    ).resolves.toBeUndefined();
    const owner = harness({ signedIn: true, store: h.store });
    await expect(
      owner.svc.refuseKeyDeletingLimitHolder("agent-1"),
    ).resolves.toBeUndefined();
  });

  // TEST_SCENARIO: a person signed in revokes the grant and deletes the Connection. Both go through, and a grant with no channel limit is no obstacle to either.
  it("lets a person signed in do both", async () => {
    const h = harness();
    const slack = await connectSlack(h);
    await limitTo(h, "agent-1", slack, [GENERAL]);
    await h.svc.setAgentConnections("agent-1", []);
    expect(h.grants.has(`${slack.id}|agent-1`)).toBe(false);

    const other = await connectSlack(h, "my-other-slack");
    await limitTo(h, "agent-1", other, [GENERAL]);
    await h.svc.deleteConnection(other.id);
    expect(h.rows.has(other.id)).toBe(false);

    const plain = await connectSlack(h, "my-plain-slack");
    await h.svc.setAgentConnections("agent-1", [plain.id]);
    await h.svc.deleteConnection(plain.id);
    expect(h.rows.has(plain.id)).toBe(false);
  });
});

describe("granting a limited Slack Account with a key", () => {
  // TEST_SCENARIO: an API key grants a Slack Account that a grant limits to some channels to an Agent nobody limited. A key must not be able to widen who reads the Account, so both ways of granting it are refused before anything is written.
  it("refuses a key granting the limited Account to an unrelated Agent", async () => {
    const h = harness({ signedIn: false });
    const slack = await connectSlack(h);
    giveToken(h, slack);
    await h.svc.setAgentConnections("agent-0", [slack.id], {});
    const owner = harness({ signedIn: true, store: h.store });
    await owner.svc.setGrantChannels({
      agentId: "agent-0",
      connectionId: slack.id,
      channels: [GENERAL],
    });

    await expect(
      h.svc.setAgentConnections("agent-1", [slack.id]),
    ).rejects.toThrow(/Only a person signed in can grant a Slack Account/);
    await expect(
      h.svc.updateAgentConnections("agent-1", {
        grant: [slack.id],
        revoke: [],
      }),
    ).rejects.toThrow(/Only a person signed in can grant a Slack Account/);
    expect(h.grants.has(`${slack.id}|agent-1`)).toBe(false);
  });

  // TEST_SCENARIO: a sub-agent, and a sub-agent of that one, take the limited Account from the Agent that holds it with a limit. The gate already holds a child to its ancestors' limits, so a key may pass the Account down the launch chain.
  it("allows a key to pass it down the launch chain", async () => {
    const h = harness({
      signedIn: false,
      launchParents: { "child-1": "agent-0", "grandchild-1": "child-1" },
    });
    const slack = await connectSlack(h);
    giveToken(h, slack);
    const owner = harness({ signedIn: true, store: h.store });
    await owner.svc.setAgentConnections("agent-0", [slack.id]);
    await owner.svc.setGrantChannels({
      agentId: "agent-0",
      connectionId: slack.id,
      channels: [GENERAL],
    });

    await h.svc.setAgentConnections("child-1", [slack.id]);
    expect(h.grants.has(`${slack.id}|child-1`)).toBe(true);
    await h.svc.setAgentConnections("grandchild-1", [slack.id]);
    expect(h.grants.has(`${slack.id}|grandchild-1`)).toBe(true);
  });

  // TEST_SCENARIO: the limited grant belongs to an Agent that is no ancestor of the child. Its parent holds the Account without a limit, so the child gets no more than its parent has and the key may spawn it; an Agent outside any chain that holds the Account is still refused.
  it("lets a child take what its parent holds, and refuses an Agent whose chain holds nothing", async () => {
    const h = harness({
      signedIn: false,
      launchParents: { "child-1": "parent-1" },
    });
    const slack = await connectSlack(h);
    giveToken(h, slack);
    const owner = harness({ signedIn: true, store: h.store });
    await owner.svc.setAgentConnections("uncle-1", [slack.id]);
    await owner.svc.setGrantChannels({
      agentId: "uncle-1",
      connectionId: slack.id,
      channels: [GENERAL],
    });
    await owner.svc.setAgentConnections("parent-1", [slack.id]);

    await h.svc.setAgentConnections("child-1", [slack.id]);
    expect(h.grants.has(`${slack.id}|child-1`)).toBe(true);
    await expect(
      h.svc.setAgentConnections("stranger-1", [slack.id]),
    ).rejects.toThrow(/Only a person signed in can grant a Slack Account/);
    expect(h.grants.has(`${slack.id}|stranger-1`)).toBe(false);
  });

  // TEST_SCENARIO: a person signed in grants the limited Account to any Agent, as the owner decides, and a key still grants a Slack Account nobody limited.
  it("lets a person grant it anywhere, and a key grant an unlimited one", async () => {
    const owner = harness();
    const limited = await connectSlack(owner);
    giveToken(owner, limited);
    await owner.svc.setAgentConnections("agent-0", [limited.id]);
    await owner.svc.setGrantChannels({
      agentId: "agent-0",
      connectionId: limited.id,
      channels: [GENERAL],
    });
    await owner.svc.setAgentConnections("agent-1", [limited.id]);
    expect(owner.grants.has(`${limited.id}|agent-1`)).toBe(true);

    const open = await connectSlack(owner, "my-open-slack");
    const key = harness({ signedIn: false, store: owner.store });
    await key.svc.setAgentConnections("agent-2", [open.id]);
    expect(key.grants.has(`${open.id}|agent-2`)).toBe(true);
  });

  // TEST_SCENARIO: a limited Account's new grant set reaches a child that mirrors it. The child's grant of the limited Account is written by that mirroring write, by a key, and its launch parent holds the Account with the limit, so it goes through.
  it("lets a limited parent's grant set reach a mirroring child", async () => {
    const h = harness({
      signedIn: false,
      launchParents: { "child-1": "parent-1" },
      mirroredChildren: async (agentId) =>
        agentId === "parent-1" ? ["child-1"] : [],
    });
    const slack = await connectSlack(h);
    const notes = await connectNotes(h);
    giveToken(h, slack);
    const owner = harness({ signedIn: true, store: h.store });
    await owner.svc.setAgentConnections("parent-1", [slack.id]);
    await owner.svc.setGrantChannels({
      agentId: "parent-1",
      connectionId: slack.id,
      channels: [GENERAL],
    });
    h.grants.delete(`${slack.id}|child-1`);
    h.grantChannels.delete(`${slack.id}|child-1`);

    await h.svc.updateAgentConnections("parent-1", {
      grant: [notes.id],
      revoke: [],
    });
    expect(h.grants.has(`${slack.id}|child-1`)).toBe(true);
    expect(h.grantChannels.get(`${slack.id}|child-1`)).toBeNull();
  });
});

describe("reading the channels to pick from", () => {
  // TEST_SCENARIO: the owner opens the picker. The api-server reads the workspace's channels with the Connection's own user token, and answers them with the flag that says the list was cut off.
  it("reads the channels with the Connection's user token", async () => {
    const asked: string[] = [];
    const h = harness({
      lister: {
        list: async (token) => {
          asked.push(token);
          return {
            ok: true,
            channels: [
              { id: GENERAL, name: "general", isPrivate: false },
              { id: RANDOM, name: "random", isPrivate: true, memberCount: 3 },
            ],
            truncated: true,
          };
        },
      },
    });
    const slack = await connectSlack(h);
    giveToken(h, slack);
    expect(await h.svc.listSlackChannels({ connectionId: slack.id })).toEqual({
      channels: [
        { id: GENERAL, name: "general", isPrivate: false },
        { id: RANDOM, name: "random", isPrivate: true, memberCount: 3 },
      ],
      truncated: true,
    });
    expect(asked).toEqual(["xoxp-real"]);
  });

  // TEST_SCENARIO: Slack refuses the read, because the token lost its scope or the app was removed. The owner reads Slack's own error code, and no part of the answer or the token reaches them; a Connection that lists no channels is refused before Slack is asked.
  it("answers Slack's error code and refuses a Connection with no channels", async () => {
    const h = harness({
      lister: fakeSlackChannelLister({
        ok: false,
        reason: "missing_scope",
      }),
    });
    const slack = await connectSlack(h);
    giveToken(h, slack);
    await expect(
      h.svc.listSlackChannels({ connectionId: slack.id }),
    ).rejects.toThrow(/"missing_scope"/);

    const notes = await connectNotes(h);
    await expect(
      h.svc.listSlackChannels({ connectionId: notes.id }),
    ).rejects.toThrow(/lists no Slack channels/);
    await expect(
      h.svc.listSlackChannels({ connectionId: "conn-gone" }),
    ).rejects.toThrow(/not found/);
  });
});
