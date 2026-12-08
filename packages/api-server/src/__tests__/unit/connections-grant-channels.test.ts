// TEST_OVERVIEW: the Slack channels one Agent may read through its grant. Only the Connection's owner sets them, only on a Connection that names the tools reading one channel, and only for an Agent that holds it. A set keeps what it wrote: a later tool mode or tool access changes the rules but never lifts the limit. A grant reads its channels back with the Agent's Connections, a duplicate id is written once, and null clears the limit. A child that mirrors its parent's grants takes the parent's channels, at create and on every later change. The owner reads the channels to pick from with the Connection's own user token.
import { describe, expect, it } from "vitest";
import type { Connection } from "api-server-api";
import { buildCatalog } from "../../modules/connections/domain/catalog.js";
import { createConnectionTemplateRegistry } from "../../modules/connections/domain/connection-template.js";
import {
  fakeSlackChannelLister,
  serviceHarness,
} from "../helpers/connections-service.js";

const templates = createConnectionTemplateRegistry(
  buildCatalog({
    slack: { clientId: "slack-client", clientSecret: "shh" },
    github: { clientId: "Iv1.client", clientSecret: "shh" },
  }),
);

const GENERAL = "C0123456789";
const RANDOM = "C9876543210";

function harness(opts: { children?: Record<string, string[]> } = {}) {
  return serviceHarness({
    parentOf: async (agentId) =>
      Object.entries(opts.children ?? {}).find(([, kids]) =>
        kids.includes(agentId),
      )?.[0] ?? null,
    templates,
    brandName: "Platform",
    ...(opts.children
      ? {
          mirroredChildren: async (agentId: string) =>
            opts.children?.[agentId] ?? [],
        }
      : {}),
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

function giveToken(h: Harness, conn: Connection): void {
  if (conn.auth.kind !== "oauth") throw new Error("not an OAuth auth");
  const path = conn.auth.accessTokenRef.path;
  const stored = h.secrets.get(path)!;
  h.secrets.set(path, {
    ...stored,
    fields: { ...stored.fields, access_token: "xoxp-real" },
  });
}

describe("the channel reads of a Connection Template", () => {
  // TEST_SCENARIO: a channel limit names a tool and the argument that carries the channel, so every tool it names must also be a read tool: one the read list does not name would be blocked by the grant's own rule anyway, and a limit that names it would never allow a read.
  it("names only tools of the Template's read list", () => {
    const slack = templates.get("slack")!;
    const reads = slack.toolAccess?.channelReads ?? {};
    expect(Object.keys(reads).length).toBeGreaterThan(0);
    for (const tool of Object.keys(reads))
      expect(slack.toolAccess?.readTools).toContain(tool);
  });
});

describe("setting the channels of one grant", () => {
  // TEST_SCENARIO: the owner picks two channels for an Agent's Slack Account. The grant stores them once each, and the Agent's Connections say which ones they are so the app can show the pick.
  it("stores the picked channels on the grant", async () => {
    const h = harness();
    const slack = await connectSlack(h);
    await h.svc.setAgentConnections("agent-1", [slack.id]);
    await h.svc.setGrantChannels({
      agentId: "agent-1",
      connectionId: slack.id,
      channels: [GENERAL, RANDOM, GENERAL],
    });
    expect(h.grantChannels.get(`${slack.id}|agent-1`)).toEqual([
      GENERAL,
      RANDOM,
    ]);
    expect(await channelsOf(h, "agent-1", slack.id)).toEqual([GENERAL, RANDOM]);
  });

  // TEST_SCENARIO: the owner changes the tool mode and the tool access after setting a limit. Both replace values of the grant, and neither may lift the limit: the channels stay until the owner clears them.
  it("keeps the channels through a new tool mode and tool access", async () => {
    const h = harness();
    const slack = await connectSlack(h);
    await h.svc.setAgentConnections("agent-1", [slack.id]);
    await h.svc.setGrantChannels({
      agentId: "agent-1",
      connectionId: slack.id,
      channels: [GENERAL],
    });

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
    await h.svc.setAgentConnections("agent-1", [slack.id]);
    await h.svc.setGrantChannels({
      agentId: "agent-1",
      connectionId: slack.id,
      channels: [GENERAL],
    });
    await h.svc.setGrantChannels({
      agentId: "agent-1",
      connectionId: slack.id,
      channels: null,
    });
    expect(h.grantChannels.get(`${slack.id}|agent-1`)).toBeNull();
    expect(await channelsOf(h, "agent-1", slack.id)).toBeUndefined();
  });

  // TEST_SCENARIO: the limit belongs to a Slack Account, because only its Template names the tools that read one channel. A Connection without that names nothing, and an Agent that does not hold the Connection has no grant to limit. Both are refused before anything is written.
  it("refuses a Connection that cannot be limited and an Agent without the grant", async () => {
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

    const slack = await connectSlack(h);
    await expect(
      h.svc.setGrantChannels({
        agentId: "agent-2",
        connectionId: slack.id,
        channels: [GENERAL],
      }),
    ).rejects.toThrow(/not granted/);
    expect(h.grantChannels.get(`${slack.id}|agent-2`)).toBeUndefined();
  });
});

describe("the channels of a child that mirrors its parent", () => {
  // TEST_SCENARIO: a sub-agent often cannot ask a person, so a grant mirrored to it copies its parent's channels: a limit the owner set before the child held the Connection, and a later change of the parent's limit. Clearing the parent's limit clears the child's too.
  it("copies the parent's limit and follows a later change", async () => {
    const h = harness({ children: { "agent-1": ["child-1"] } });
    const slack = await connectSlack(h);
    await h.svc.setAgentConnections("agent-1", [slack.id]);
    await h.svc.setGrantChannels({
      agentId: "agent-1",
      connectionId: slack.id,
      channels: [GENERAL],
    });
    expect(h.grantChannels.get(`${slack.id}|child-1`)).toEqual([GENERAL]);

    await h.svc.setGrantChannels({
      agentId: "agent-1",
      connectionId: slack.id,
      channels: [RANDOM],
    });
    expect(h.grantChannels.get(`${slack.id}|child-1`)).toEqual([RANDOM]);

    await h.svc.setGrantChannels({
      agentId: "agent-1",
      connectionId: slack.id,
      channels: null,
    });
    expect(h.grantChannels.get(`${slack.id}|child-1`)).toBeNull();
  });
});

describe("reading the channels to pick from", () => {
  // TEST_SCENARIO: the owner opens the picker. The api-server reads the workspace's channels with the Connection's own user token, and answers them with the flag that says the list was cut off.
  it("reads the channels with the Connection's user token", async () => {
    const asked: string[] = [];
    const h = serviceHarness({
      parentOf: async () => null,
      templates,
      brandName: "Platform",
      slackChannelLister: {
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
    const h = serviceHarness({
      parentOf: async () => null,
      templates,
      brandName: "Platform",
      slackChannelLister: fakeSlackChannelLister({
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
