// TEST_OVERVIEW: the tool access of one grant: one Agent on one MCP Connection. Only the Connection's owner sets it, only for an Agent that holds the Connection, and only on a Connection whose requests the gateway reads. A change for one Agent leaves every other Agent's access as it was. An override equal to the rule of its tool's group is dropped, and the number of overrides, the length of a tool name and the size of the whole access are capped. Rules for some calls of a tool are kept as they are, beside the tool's own rule or without one. A rule that limits tool calls writes the Connection's Secret again first, so an older Secret asks the gateway for request bodies. A new grant starts safe: read only on a Template whose default mode is read only, as the Slack Account, and reads allowed with every other tool asking elsewhere. Each grant's access comes with the Agent's Connections: the stored access, else the access of the Connection's mode, and none for a Connection the gateway does not read. A grant that is new when it is written starts safe, also when another request revoked it after the first read. A new grant never starts looser than its Connection's tool mode: each group takes the stricter rule of the safe start and the mode. A new grant of a sub-agent copies what its parent's grant of that Connection stores, nothing included, and a Connection the parent does not hold takes the starting access; a later change of the parent's access does not reach the sub-agent.
import { describe, expect, it } from "vitest";
import type { ArgumentRule, Connection, GrantToolAccess } from "api-server-api";
import { grantToolAccessSchema } from "api-server-api";
import { buildCatalog } from "../../modules/connections/domain/catalog.js";
import { createConnectionTemplateRegistry } from "../../modules/connections/domain/connection-template.js";
import {
  fakeMcpToolLister,
  newConnectionsStore,
  serviceHarness,
  type ConnectionsStore,
} from "../helpers/connections-service.js";
import type { XactLock } from "../../core/xact-lock.js";

const templates = createConnectionTemplateRegistry(
  buildCatalog({
    slack: { clientId: "slack-client", clientSecret: "shh" },
    github: { clientId: "Iv1.client", clientSecret: "shh" },
  }),
);

const HOSTS_ANNOTATION = "agent-platform.ai/injection-hosts";

const NOTES_TOOLS = [
  { name: "notes_search", readOnly: true },
  { name: "notes_write", readOnly: false },
];

const READ_ONLY: GrantToolAccess = {
  read: "allow",
  write: "block",
  overrides: {},
};
const ASK_WRITES: GrantToolAccess = {
  read: "allow",
  write: "ask",
  overrides: {},
};
const ALLOW_ALL: GrantToolAccess = {
  read: "allow",
  write: "allow",
  overrides: {},
};

const NO_CLOSING: ArgumentRule = {
  matchExpressions: [{ key: "state", operator: "In", values: ["closed"] }],
  rule: "block",
};

function harness(
  opts: {
    ownerId?: string;
    store?: ConnectionsStore;
    lock?: XactLock;
    children?: Record<string, string[]>;
    grantSetFails?: (connectionId: string) => boolean;
    fanOutApply?: (
      agentId: string,
      ownedSourceIds: ReadonlySet<string>,
    ) => Promise<void>;
    fanOutPublish?: (agentId: string) => Promise<void>;
    fanOutProject?: (agentId: string, connectionIds: string[]) => Promise<void>;
    restricted?: readonly string[];
  } = {},
) {
  const parentOf = async (agentId: string) =>
    Object.entries(opts.children ?? {}).find(([, kids]) =>
      kids.includes(agentId),
    )?.[0] ?? null;
  return serviceHarness({
    parentOf,
    templates,
    brandName: "Platform",
    mcpToolLister: fakeMcpToolLister({ ok: true, tools: NOTES_TOOLS }),
    ...(opts.ownerId ? { ownerId: opts.ownerId } : {}),
    ...(opts.store ? { store: opts.store } : {}),
    ...(opts.lock ? { lock: opts.lock } : {}),
    ...(opts.grantSetFails ? { grantSetFails: opts.grantSetFails } : {}),
    ...(opts.fanOutApply ? { fanOutApply: opts.fanOutApply } : {}),
    ...(opts.fanOutPublish ? { fanOutPublish: opts.fanOutPublish } : {}),
    ...(opts.fanOutProject ? { fanOutProject: opts.fanOutProject } : {}),
    ...(opts.restricted
      ? {
          isRestrictedAgent: async (id: string) =>
            opts.restricted!.includes(id),
          insideHosts: ["mcp.example.com"],
        }
      : {}),
  });
}

type Harness = ReturnType<typeof harness>;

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

function credentialedMcp(id: string): Connection {
  return {
    id,
    ownerId: "owner",
    templateId: "custom-mcp-none",
    name: id,
    inputs: {},
    auth: {
      kind: "header",
      valueRef: { storeId: "test", path: `secret-of-${id}`, field: "value" },
      headerName: "Authorization",
      valueFormat: "Bearer {value}",
    },
    contributions: [
      {
        kind: "egress-inject",
        host: "made.example.com",
        headerName: "Authorization",
        valueFormat: "Bearer {value}",
      },
      { kind: "mcp-entry", name: id, url: "https://made.example.com/mcp" },
    ],
  } as unknown as Connection;
}

async function connectSlack(h: Harness): Promise<Connection> {
  const id = await h.svc.createFromTemplate({
    templateId: "slack",
    authKind: "oauth",
    name: "my-slack",
  });
  return h.rows.get(id)!;
}

async function accessOf(
  h: Harness,
  agentId: string,
  connectionId: string,
): Promise<GrantToolAccess | undefined> {
  const listed = await h.svc.getAgentConnections(agentId);
  return listed.connections.find((c) => c.connectionId === connectionId)
    ?.toolAccess;
}

function secretPathOf(connection: Connection): string {
  if (connection.auth.kind === "oauth")
    return connection.auth.accessTokenRef.path;
  if (connection.auth.kind === "header") return connection.auth.valueRef.path;
  throw new Error(`no Secret on a ${connection.auth.kind} auth`);
}

function dropBodyCheck(h: Harness, connection: Connection): void {
  const path = secretPathOf(connection);
  const stored = h.secrets.get(path)!;
  const entries = JSON.parse(stored.annotations[HOSTS_ANNOTATION]!) as {
    checkBody?: boolean;
  }[];
  h.secrets.set(path, {
    ...stored,
    annotations: {
      [HOSTS_ANNOTATION]: JSON.stringify(
        entries.map(({ checkBody: _, ...entry }) => entry),
      ),
    },
  });
}

function asksForBodies(h: Harness, connection: Connection): boolean {
  const entries = JSON.parse(
    h.secrets.get(secretPathOf(connection))!.annotations[HOSTS_ANNOTATION]!,
  ) as { checkBody?: boolean }[];
  return entries.some((entry) => entry.checkBody === true);
}

describe("setting the tool access of one grant", () => {
  // TEST_SCENARIO: two Agents hold the same Connection. The owner opens it for one of them only, and the other Agent keeps the access it had.
  it("changes one Agent's access and no other", async () => {
    const h = harness();
    const notes = await connectNotes(h);
    await h.svc.setAgentConnections("agent-1", [notes.id]);
    await h.svc.setAgentConnections("agent-2", [notes.id]);

    await h.svc.setGrantToolAccess({
      agentId: "agent-1",
      connectionId: notes.id,
      access: ALLOW_ALL,
    });
    expect(await accessOf(h, "agent-1", notes.id)).toEqual(ALLOW_ALL);
    expect(await accessOf(h, "agent-2", notes.id)).toEqual(ASK_WRITES);
  });

  // TEST_SCENARIO: a Restricted Agent and an ordinary Agent hold the same Connection, and the owner sets its tool mode to allow all. The Restricted Agent's grant answers with the access the gate enforces, where every write asks, the ordinary Agent's with the mode's; and nobody sets the Restricted Agent's writes to allow.
  it("answers a Restricted Agent's grant as enforced, and refuses a write allow", async () => {
    const h = harness({ restricted: ["vault"] });
    const notes = await connectNotes(h);
    await h.svc.setAgentConnections("vault", [notes.id]);
    await h.svc.setAgentConnections("agent-1", [notes.id]);

    await h.svc.setToolMode({ id: notes.id, mode: "allow-all" });
    expect(await accessOf(h, "vault", notes.id)).toEqual(ASK_WRITES);
    expect(await accessOf(h, "agent-1", notes.id)).toEqual(ALLOW_ALL);
    await expect(
      h.svc.setGrantToolAccess({
        agentId: "vault",
        connectionId: notes.id,
        access: ALLOW_ALL,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  // TEST_SCENARIO: someone who is not the Connection's owner sets the access, also an Editor of the Agent, whose own service does not find the owner's Connection. The call is refused and the grant keeps its access.
  it("refuses anyone but the Connection's owner", async () => {
    const store = newConnectionsStore();
    const owner = harness({ store });
    const notes = await connectNotes(owner);
    await owner.svc.setAgentConnections("agent-1", [notes.id]);

    const editor = harness({ store, ownerId: "editor" });
    await expect(
      editor.svc.setGrantToolAccess({
        agentId: "agent-1",
        connectionId: notes.id,
        access: ALLOW_ALL,
      }),
    ).rejects.toThrow(/not found/);
    expect(await accessOf(owner, "agent-1", notes.id)).toEqual(ASK_WRITES);
  });

  // TEST_SCENARIO: the access belongs to a grant, so an Agent that does not hold the Connection has none to set. A Connection whose requests pass the gateway unread, such as an MCP server with no auth, or one with no MCP server, has no access the gate could hold.
  it("refuses an Agent without the grant and a Connection the gateway does not read", async () => {
    const h = harness();
    const notes = await connectNotes(h);
    await expect(
      h.svc.setGrantToolAccess({
        agentId: "agent-1",
        connectionId: notes.id,
        access: READ_ONLY,
      }),
    ).rejects.toThrow(/not granted/);

    const open = await h.svc.createFromTemplate({
      templateId: "custom-mcp-none",
      authKind: "none",
      name: "my-open-mcp",
      url: "https://open.example.com/mcp",
    });
    const header = await h.svc.createFromTemplate({
      templateId: "custom-header",
      authKind: "header",
      name: "my-api",
      host: "api.example.com",
      headerName: "X-Api-Key",
      value: "secret",
    });
    await h.svc.setAgentConnections("agent-1", [open, header]);
    for (const connectionId of [open, header])
      await expect(
        h.svc.setGrantToolAccess({
          agentId: "agent-1",
          connectionId,
          access: READ_ONLY,
        }),
      ).rejects.toThrow(/no MCP server whose requests the platform reads/);
  });

  // TEST_SCENARIO: a client sends an override for every tool, also for tools whose rule equals their group's. Only the overrides that differ are stored: a read tool that asks while reads are allowed, and a tool the list does not name that is allowed while writes ask.
  it("drops an override equal to its group's rule", async () => {
    const h = harness();
    const notes = await connectNotes(h);
    await h.svc.setAgentConnections("agent-1", [notes.id]);
    await h.svc.setGrantToolAccess({
      agentId: "agent-1",
      connectionId: notes.id,
      access: {
        read: "allow",
        write: "ask",
        overrides: {
          notes_search: "ask",
          notes_write: "ask",
          notes_new: "allow",
          notes_other: "ask",
        },
      },
    });
    expect(h.grantAccess.get(`${notes.id}|agent-1`)).toEqual({
      read: "allow",
      write: "ask",
      overrides: { notes_search: "ask", notes_new: "allow" },
    });
  });

  // TEST_SCENARIO: the access is stored on the grant row and read on every tool call, so its size is capped: a tool name longer than 256 characters, an empty one, and more than 500 overrides that differ from their group are refused.
  it("caps the overrides and the length of a tool name", async () => {
    const h = harness();
    const notes = await connectNotes(h);
    await h.svc.setAgentConnections("agent-1", [notes.id]);
    const set = (overrides: Record<string, "allow" | "ask" | "block">) =>
      h.svc.setGrantToolAccess({
        agentId: "agent-1",
        connectionId: notes.id,
        access: { read: "allow", write: "ask", overrides },
      });
    await expect(set({ ["t".repeat(257)]: "block" })).rejects.toThrow(
      /1 to 256 characters/,
    );
    await expect(set({ "": "block" })).rejects.toThrow(/1 to 256 characters/);
    const many = Object.fromEntries(
      Array.from({ length: 501 }, (_, i) => [`tool_${i}`, "block" as const]),
    );
    await expect(set(many)).rejects.toThrow(/at most 500/);
    const fine = Object.fromEntries(
      Array.from({ length: 501 }, (_, i) => [
        `tool_${i}`,
        i === 0 ? ("block" as const) : ("ask" as const),
      ]),
    );
    await set(fine);
    expect(h.grantAccess.get(`${notes.id}|agent-1`)?.overrides).toEqual({
      tool_0: "block",
    });
  });

  // TEST_SCENARIO: a client sends rules for some calls of three tools: one beside a rule equal to the tool's group, one beside a rule of its own, and one beside no rule. They are stored as sent and only the rule equal to the group's is dropped. A tool sent with neither is not stored. The access is read on every tool call, so one too large to read each time is refused.
  it("keeps the argument rules of a tool, up to a size", async () => {
    const h = harness();
    const { id } = await connectNotes(h);
    await h.svc.setAgentConnections("agent-1", [id]);
    const when = [NO_CLOSING];
    const set = (overrides: GrantToolAccess["overrides"]) =>
      h.svc.setGrantToolAccess({
        agentId: "agent-1",
        connectionId: id,
        access: { ...ASK_WRITES, overrides },
      });
    await set({
      notes_write: { rule: "ask", when },
      notes_new: { rule: "allow", when },
      notes_other: { when },
      notes_empty: { when: [] },
      notes_word: { rule: "block" },
    });
    expect(h.grantAccess.get(`${id}|agent-1`)?.overrides).toEqual({
      notes_write: { when },
      notes_new: { rule: "allow", when },
      notes_other: { when },
      notes_word: "block",
    });
    await expect(
      set({ notes_write: { when: Array(4000).fill(NO_CLOSING) } }),
    ).rejects.toThrow(/at most 256 KiB/);
  });

  // TEST_SCENARIO: a rule compares an argument with a long text, a number and false, and names an argument with a long name: only the size of the whole access bounds them. A comparison without its values is not accepted, nor a whole number JavaScript does not hold exactly, nor half a character or a control character, nor a field the platform does not know.
  it("accepts only well-formed argument rules", () => {
    const accepts = (w: object) =>
      grantToolAccessSchema.safeParse({ ...ASK_WRITES, overrides: { w } })
        .success;
    const values = ["x".repeat(10_000) + "😀", 2 ** 53 - 1, false];
    const on = (expression: object, more: object = {}) => ({
      when: [
        {
          matchExpressions: [
            { key: "a", operator: "In", values, ...expression },
          ],
          rule: "block",
          ...more,
        },
      ],
    });
    expect(accepts(on({}))).toBe(true);
    expect(accepts(on({ key: "a".repeat(10_000) }))).toBe(true);
    for (const entry of [
      on({ values: undefined }),
      on({ values: [] }),
      on({ values: [2 ** 53] }),
      on({ values: ["\ud800"] }),
      on({ values: ["a\n"] }),
      on({ key: ["a"] }),
      on({ key: "a " }),
      on({ operator: "Exists" }),
      on({}, { matchExpressions: [] }),
      on({}, { also: ["a"] }),
      { ...on({}), unless: [] },
    ])
      expect([entry, accepts(entry)]).toEqual([entry, false]);
  });

  // TEST_SCENARIO: a grant allows every tool but some calls of one. The gate has to read the calls to tell them apart, so the Connection's Secret asks for request bodies as for any rule that limits. A Restricted Agent may not get a rule that lets some writes go without asking.
  it("treats an argument rule as a limit, and refuses one that opens a Restricted Agent", async () => {
    const h = harness({ restricted: ["vault"] });
    const notes = await connectNotes(h);
    dropBodyCheck(h, notes);
    const set = async (agentId: string, base: object, rule: ArgumentRule) => {
      await h.svc.setAgentConnections(agentId, [notes.id]);
      const overrides = { notes_write: { when: [rule] } };
      const access = { ...ASK_WRITES, ...base, overrides };
      const connectionId = notes.id;
      await h.svc.setGrantToolAccess({ agentId, connectionId, access });
    };
    await set("agent-1", ALLOW_ALL, NO_CLOSING);
    expect(asksForBodies(h, notes)).toBe(true);
    await expect(
      set("vault", {}, { ...NO_CLOSING, rule: "allow" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  // TEST_SCENARIO: the Connection was made before every MCP Connection with a Secret asked the gateway for request bodies. A rule that limits tool calls writes its Secret again with the flag before it is stored, so the gate can read the calls instead of refusing every one.
  it("writes the body check on an older Secret before a limiting rule", async () => {
    const h = harness();
    const notes = await connectNotes(h);
    await h.svc.setAgentConnections("agent-1", [notes.id]);
    dropBodyCheck(h, notes);
    await h.svc.setGrantToolAccess({
      agentId: "agent-1",
      connectionId: notes.id,
      access: ALLOW_ALL,
    });
    expect(asksForBodies(h, notes)).toBe(false);
    await h.svc.setGrantToolAccess({
      agentId: "agent-1",
      connectionId: notes.id,
      access: { ...ALLOW_ALL, overrides: { notes_write: "block" } },
    });
    expect(asksForBodies(h, notes)).toBe(true);
  });
});

describe("revoking a grant", () => {
  // TEST_SCENARIO: the rollback cannot project the prior set either, so nothing confirms that the gateway stops carrying the added Connection. The added grant stays with its tool rules until a later write of the set converges, since a grant whose credential may still be carried has to keep holding its calls.
  it("keeps an added grant when the prior set cannot be projected back", async () => {
    const h = harness({
      fanOutApply: async () => {
        throw new Error("projection failed");
      },
    });
    const notes = await connectNotes(h);
    await expect(
      h.svc.setAgentConnections("agent-1", [notes.id]),
    ).rejects.toThrow(/projection failed/);
    expect(h.grants.has(`${notes.id}|agent-1`)).toBe(true);
  });

  // TEST_SCENARIO: the gateway carries a Connection's credential until the controller projects the grant set without it and reloads. The grant's tool access must therefore hold until that projection succeeds, and the runtime is told only once the revoked row is gone: a set that adds one Connection and revokes another leaves every grant as it was when the projection fails, and the next call converges.
  it("keeps the grants while the gateway's reach is not projected", async () => {
    let failProjection = 0;
    const published: { agentId: string; stillHeld: boolean }[] = [];
    const projected: { ids: string[]; added: boolean }[] = [];
    let notesId = "";
    let slackId = "";
    const h = harness({
      fanOutProject: async (_agentId, connectionIds) =>
        void projected.push({
          ids: connectionIds,
          added: h.grants.has(`${slackId}|agent-1`),
        }),
      fanOutApply: async () => {
        if (failProjection === 0) return;
        failProjection--;
        throw new Error("projection failed");
      },
      fanOutPublish: async (agentId) => {
        published.push({
          agentId,
          stillHeld: h.grants.has(`${notesId}|${agentId}`),
        });
      },
    });
    const notes = await connectNotes(h);
    const slack = await connectSlack(h);
    notesId = notes.id;
    slackId = slack.id;
    await h.svc.setAgentConnections("agent-1", [notes.id]);
    await h.svc.setGrantToolAccess({
      agentId: "agent-1",
      connectionId: notes.id,
      access: ALLOW_ALL,
    });

    published.length = 0;
    projected.length = 0;
    failProjection = 1;
    await expect(
      h.svc.setAgentConnections("agent-1", [slack.id]),
    ).rejects.toThrow(/projection failed/);
    expect(h.grants.has(`${notes.id}|agent-1`)).toBe(true);
    expect(h.grantAccess.get(`${notes.id}|agent-1`)).toEqual(ALLOW_ALL);
    expect(h.grants.has(`${slack.id}|agent-1`)).toBe(false);
    expect(projected.at(-1)).toEqual({ ids: [notes.id], added: true });

    await h.svc.setAgentConnections("agent-1", [slack.id]);
    expect(h.grants.has(`${notes.id}|agent-1`)).toBe(false);
    expect(h.grants.has(`${slack.id}|agent-1`)).toBe(true);
    expect(published).toEqual([{ agentId: "agent-1", stillHeld: false }]);
  });
});

// TEST_SCENARIO: the second Connection of a set fails to be written. The rows of one set are written together, so neither lands, and the grants the Agent already held stay as they were.
it("grants nothing when one grant of the set fails", async () => {
  let failing: string | null = null;
  const h = harness({ grantSetFails: (id) => id === failing });
  const notes = await connectNotes(h);
  const slack = await connectSlack(h);
  await h.svc.setAgentConnections("agent-2", [notes.id]);
  await h.svc.setGrantToolAccess({
    agentId: "agent-2",
    connectionId: notes.id,
    access: ALLOW_ALL,
  });
  failing = slack.id;
  await expect(
    h.svc.setAgentConnections("agent-1", [notes.id, slack.id]),
  ).rejects.toThrow(/grant failed/);
  expect(h.grants.has(`${notes.id}|agent-1`)).toBe(false);
  expect(h.grants.has(`${slack.id}|agent-1`)).toBe(false);
  expect(h.grantAccess.get(`${notes.id}|agent-2`)).toEqual(ALLOW_ALL);
});

// TEST_SCENARIO: a Connection the owner makes while the set is written is granted to the Agent and taken away again by the same write. The owner's Connections the egress sync reads come from inside the lock, so the sync removes that Connection's derived allow rule rather than skipping it as a Connection the owner no longer has.
it("tells the egress sync about a Connection made while the set was written", async () => {
  const store = newConnectionsStore();
  let appear: { row: Connection; grant: string } | null = null;
  const lock: XactLock = async (key, fn) => {
    if (appear && key === "agent:connections:agent-1") {
      store.rows.set(appear.row.id, appear.row);
      store.grants.add(appear.grant);
      appear = null;
    }
    return fn();
  };
  let ownedSourceIds: ReadonlySet<string> = new Set();
  const h = harness({
    store,
    lock,
    fanOutApply: async (agentId, owned) => {
      if (agentId === "agent-1") ownedSourceIds = owned;
    },
  });
  const notes = await connectNotes(h);
  await h.svc.setAgentConnections("agent-1", [notes.id]);
  const made = await h.svc.createFromTemplate({
    templateId: "custom-mcp-none",
    authKind: "none",
    name: "my-made",
    url: "https://made.example.com/mcp",
    headerName: "X-Api-Key",
    value: "made-key",
  });
  appear = {
    row: store.rows.get(made)!,
    grant: `${made}|agent-1`,
  };
  store.rows.delete(made);
  ownedSourceIds = new Set();

  await h.svc.setAgentConnections("agent-1", [notes.id]);
  expect(ownedSourceIds.has(made)).toBe(true);
  expect(h.grants.has(`${made}|agent-1`)).toBe(false);
});

// TEST_SCENARIO: the owner makes a Connection and the set keeps it while the write runs, so the Connection is in the set but was not in the owner's Connections the set read before its lock. The set must grant it rather than refuse it as one the owner does not have.
it("grants a Connection made while the set was written", async () => {
  const store = newConnectionsStore();
  let appear: { row: Connection; grant: string } | null = null;
  const lock: XactLock = async (key, fn) => {
    if (appear && key === "agent:connections:agent-1") {
      store.rows.set(appear.row.id, appear.row);
      appear = null;
    }
    return fn();
  };
  const h = harness({ store, lock });
  const notes = await connectNotes(h);
  const made = "conn-made";
  appear = { row: credentialedMcp(made), grant: `${made}|agent-1` };

  await h.svc.setAgentConnections("agent-1", [notes.id, made]);
  expect(h.grants.has(`${notes.id}|agent-1`)).toBe(true);
  expect(h.grants.has(`${made}|agent-1`)).toBe(true);
  expect(h.grantAccess.get(`${made}|agent-1`)).toEqual(ASK_WRITES);
});

describe("the tool access a new grant starts with", () => {
  // TEST_SCENARIO: a new grant starts safe. A Slack Account posts as the owner, so it starts read only; any other MCP Connection starts with reads allowed and writes asking. A Connection the gateway does not read stores nothing.
  it("starts safe", async () => {
    const h = harness();
    const slack = await connectSlack(h);
    const notes = await connectNotes(h);
    const header = await h.svc.createFromTemplate({
      templateId: "custom-header",
      authKind: "header",
      name: "my-api",
      host: "api.example.com",
      headerName: "X-Api-Key",
      value: "secret",
    });
    await h.svc.setAgentConnections("agent-1", [slack.id, notes.id, header]);
    expect(h.grantAccess.get(`${slack.id}|agent-1`)).toEqual(READ_ONLY);
    expect(h.grantAccess.get(`${notes.id}|agent-1`)).toEqual(ASK_WRITES);
    expect(h.grantAccess.get(`${header}|agent-1`)).toBeNull();
  });

  // TEST_SCENARIO: another request revokes a grant after this request read the Agent's grants and before it takes the Agent's lock, so the Connection is new again when the grant is written. It still starts safe, not with its Connection's mode, which allows all here, and its older Secret is written again to ask for request bodies.
  it("starts safe for a grant that became new after the first read", async () => {
    const store = newConnectionsStore();
    let revokeOnLock: string | null = null;
    const lock: XactLock = async (key, fn) => {
      if (revokeOnLock && key === "agent:connections:agent-1") {
        store.grants.delete(revokeOnLock);
        store.grantAccess.delete(revokeOnLock);
        revokeOnLock = null;
      }
      return fn();
    };
    const h = harness({ store, lock });
    const notes = await connectNotes(h);
    await h.svc.setAgentConnections("agent-1", [notes.id]);
    await h.svc.setGrantToolAccess({
      agentId: "agent-1",
      connectionId: notes.id,
      access: ALLOW_ALL,
    });
    dropBodyCheck(h, notes);

    revokeOnLock = `${notes.id}|agent-1`;
    await h.svc.setAgentConnections("agent-1", [notes.id]);
    expect(revokeOnLock).toBeNull();
    expect(h.grantAccess.get(`${notes.id}|agent-1`)).toEqual(ASK_WRITES);
    expect(asksForBodies(h, notes)).toBe(true);
  });

  // TEST_SCENARIO: the owner opened a Connection for one Agent, then grants it to another. The new grant starts safe and does not copy the first Agent's access, and a grant the Agent already holds keeps its own access when the set is written again.
  it("never copies another Agent's access, and keeps an existing grant's", async () => {
    const h = harness();
    const notes = await connectNotes(h);
    await h.svc.setAgentConnections("agent-1", [notes.id]);
    await h.svc.setGrantToolAccess({
      agentId: "agent-1",
      connectionId: notes.id,
      access: ALLOW_ALL,
    });
    await h.svc.setAgentConnections("agent-2", [notes.id]);
    expect(await accessOf(h, "agent-2", notes.id)).toEqual(ASK_WRITES);
    await h.svc.setAgentConnections("agent-1", [notes.id]);
    expect(await accessOf(h, "agent-1", notes.id)).toEqual(ALLOW_ALL);
  });

  // TEST_SCENARIO: a new grant of a Connection whose Secret does not ask for request bodies yet starts with a rule that limits tool calls. Its Secret is written again with the flag, so the gate can read the Agent's calls from the start.
  it("writes the body check on an older Secret for a new limiting grant", async () => {
    const h = harness();
    const notes = await connectNotes(h);
    dropBodyCheck(h, notes);
    await h.svc.setAgentConnections("agent-1", [notes.id]);
    expect(asksForBodies(h, notes)).toBe(true);
  });
});

describe("reading the tool access of an Agent's grants", () => {
  // TEST_SCENARIO: a client lists an Agent's Connections. Each grant of a Connection the gateway reads carries its access: the stored one, else the access of the Connection's mode. A grant of any other Connection carries none.
  it("returns the access of each grant the gateway reads", async () => {
    const h = harness();
    const notes = await connectNotes(h);
    const slack = await connectSlack(h);
    const header = await h.svc.createFromTemplate({
      templateId: "custom-header",
      authKind: "header",
      name: "my-api",
      host: "api.example.com",
      headerName: "X-Api-Key",
      value: "secret",
    });
    await h.svc.setAgentConnections("agent-1", [notes.id, slack.id, header]);
    await h.svc.setToolMode({ id: slack.id, mode: "allow-all" });

    const listed = await h.svc.getAgentConnections("agent-1");
    const byId = new Map(listed.connections.map((c) => [c.connectionId, c]));
    expect(byId.get(notes.id)?.toolAccess).toEqual(ASK_WRITES);
    expect(byId.get(slack.id)?.toolAccess).toEqual(ALLOW_ALL);
    expect(byId.get(header)).not.toHaveProperty("toolAccess");
  });
});

describe("a new grant and its Connection's mode", () => {
  // TEST_SCENARIO: the owner set a Connection to read only, then grants it to a new Agent. The safe start would let writes ask, which is looser than the owner's choice, so writes stay blocked. A Connection that needs approval starts the same as the safe start.
  it("never starts looser than the mode", async () => {
    const h = harness();
    const notes = await connectNotes(h);
    await h.svc.setToolMode({ id: notes.id, mode: "read-only" });
    await h.svc.setAgentConnections("agent-1", [notes.id]);
    expect(h.grantAccess.get(`${notes.id}|agent-1`)).toEqual(READ_ONLY);

    await h.svc.setToolMode({ id: notes.id, mode: "needs-approval" });
    await h.svc.setAgentConnections("agent-2", [notes.id]);
    expect(h.grantAccess.get(`${notes.id}|agent-2`)).toEqual(ASK_WRITES);
  });

  // TEST_SCENARIO: the owner let a Slack Account post as them, with allow all. The mode is looser than the safe start, so a new grant still starts read only, as the safe start says.
  it("keeps the safe start where the mode is looser", async () => {
    const h = harness();
    const slack = await connectSlack(h);
    await h.svc.setToolMode({ id: slack.id, mode: "allow-all" });
    await h.svc.setAgentConnections("agent-1", [slack.id]);
    expect(h.grantAccess.get(`${slack.id}|agent-1`)).toEqual(READ_ONLY);
  });
});

describe("the grants of a sub-agent", () => {
  async function parentWithThreeGrants(h: Harness) {
    const notes = await connectNotes(h);
    const slack = await connectSlack(h);
    const other = await h.svc.createFromTemplate({
      templateId: "custom-mcp-none",
      authKind: "none",
      name: "my-other",
      url: "https://other.example.com/mcp",
      headerName: "X-Api-Key",
      value: "other-key",
    });
    const unheld = await h.svc.createFromTemplate({
      templateId: "custom-mcp-none",
      authKind: "none",
      name: "my-unheld",
      url: "https://unheld.example.com/mcp",
      headerName: "X-Api-Key",
      value: "unheld-key",
    });
    await h.svc.setAgentConnections("agent-1", [notes.id, slack.id, other]);
    await h.svc.setGrantToolAccess({
      agentId: "agent-1",
      connectionId: notes.id,
      access: ALLOW_ALL,
    });
    await h.svc.setToolMode({ id: other, mode: "allow-all" });
    return { notes: notes.id, slack: slack.id, other, unheld };
  }

  // TEST_SCENARIO: a sub-agent gets its grants at create. Each copies the parent's grant: the access the owner opened for the parent, looser than the safe start, the parent's read only on Slack, and nothing where the parent stores nothing. A Connection the parent does not hold takes the starting access.
  it("copies the parent's access at create", async () => {
    const children: Record<string, string[]> = {};
    const h = harness({ children });
    const ids = await parentWithThreeGrants(h);
    children["agent-1"] = ["child-1"];
    await h.svc.setAgentConnections("child-1", [
      ids.notes,
      ids.slack,
      ids.other,
      ids.unheld,
    ]);
    expect(h.grantAccess.get(`${ids.notes}|child-1`)).toEqual(ALLOW_ALL);
    expect(h.grantAccess.get(`${ids.slack}|child-1`)).toEqual(READ_ONLY);
    expect(h.grantAccess.has(`${ids.other}|child-1`)).toBe(true);
    expect(h.grantAccess.get(`${ids.other}|child-1`)).toBeNull();
    expect(h.grantAccess.get(`${ids.unheld}|child-1`)).toEqual(ASK_WRITES);
  });

  // TEST_SCENARIO: a sub-agent given some of its parent's connections copies the parent's grants at create the same way. Its grant set is not kept in step with the parent's, and neither is its access: a later change of the parent's access does not reach it.
  it("copies the parent's access at create once", async () => {
    const children: Record<string, string[]> = {};
    const h = harness({ children });
    const ids = await parentWithThreeGrants(h);
    children["agent-1"] = ["child-1"];
    await h.svc.setAgentConnections("child-1", [ids.notes, ids.other]);
    expect(h.grantAccess.get(`${ids.notes}|child-1`)).toEqual(ALLOW_ALL);
    expect(h.grantAccess.get(`${ids.other}|child-1`)).toBeNull();

    await h.svc.setGrantToolAccess({
      agentId: "agent-1",
      connectionId: ids.notes,
      access: READ_ONLY,
    });
    expect(h.grantAccess.get(`${ids.notes}|child-1`)).toEqual(ALLOW_ALL);
  });
});
