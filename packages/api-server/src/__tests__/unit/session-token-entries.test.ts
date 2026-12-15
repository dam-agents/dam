// TEST_OVERVIEW: which MCP entries of a Connection the api-server marks to carry the Session token when it delivers them to an Agent's runtime. The gateway removes the token only on a chain, and a host has a chain only when a Connection injects its credential into it. So only an entry with an https address on such a host is marked. An entry of a Connection with no credential, an entry on plain http, an entry on another host and an entry of an OAuth Connection nobody has signed in to yet get no mark, and a mark the stored entry carries itself is dropped: their requests pass the gateway unread, so the token would reach the server the Connection names. The state an Agent's runtime is sent carries the marks so decided, for each granted Connection by its own credential, and no mark on the platform's own entries.
import type { Connection, Contribution } from "api-server-api";
import { connectionGrants, type Db } from "db";
import { describe, expect, it } from "vitest";
import { withSessionTokenEntries } from "../../modules/connections/domain/tool-access.js";
import type { OutboxRepo } from "../../modules/runtime-delivery/infrastructure/outbox-repo.js";
import { createStateBuilder } from "../../modules/runtime-delivery/services/state-builder.js";

const header: Connection["auth"] = {
  kind: "header",
  valueRef: { path: "connection-1", field: "value" },
  headerName: "Authorization",
  valueFormat: "Bearer {value}",
};

const oauth = (signedIn: boolean): Connection["auth"] => ({
  kind: "oauth",
  clientId: "client",
  accessTokenRef: { path: "connection-2", field: "access_token" },
  scopes: [],
  tokenUrl: "https://auth.example.com/token",
  authorizationUrl: "https://auth.example.com/authorize",
  ...(signedIn ? { connectedAt: 1 } : {}),
});

const entry = (url: string, mark?: boolean): Contribution => ({
  kind: "mcp-entry",
  name: "tools",
  url,
  ...(mark === undefined ? {} : { carriesSessionToken: mark }),
});

const inject = (host: string): Contribution => ({
  kind: "egress-inject",
  host,
  headerName: "Authorization",
  valueFormat: "Bearer {value}",
});

const marked = (auth: Connection["auth"], contributions: Contribution[]) =>
  withSessionTokenEntries({ auth, contributions })
    .filter((c) => c.kind === "mcp-entry")
    .map((c) => c.carriesSessionToken === true);

describe("the MCP entries that carry the Session token", () => {
  // TEST_SCENARIO: a custom MCP Connection with a credential: the gateway has a chain for its host, so its entry is marked, also when the injection names the host with its port, and the other contributions go on as they are.
  it("marks the entry of a Connection that injects a credential into its host", () => {
    const contributions = [
      inject("mcp.example.com"),
      entry("https://mcp.example.com/mcp"),
    ];
    expect(withSessionTokenEntries({ auth: header, contributions })).toEqual([
      contributions[0],
      { ...contributions[1], carriesSessionToken: true },
    ]);
    expect(
      marked(header, [
        inject("mcp.example.com:8443"),
        entry("https://MCP.example.com:8443/mcp"),
      ]),
    ).toEqual([true]);
  });

  // TEST_SCENARIO: a custom MCP Connection with a URL and no credential has no Secret and so no chain; its call leaves as a TLS tunnel the gateway cannot read. Its entry gets no mark.
  it("gives no mark to the entry of a Connection with no credential", () => {
    expect(
      marked({ kind: "none" }, [
        { kind: "egress-allow", host: "mcp.example.com" },
        entry("https://mcp.example.com/mcp"),
      ]),
    ).toEqual([false]);
    expect(
      marked({ kind: "none" }, [
        inject("mcp.example.com"),
        entry("https://mcp.example.com/mcp"),
      ]),
    ).toEqual([false]);
  });

  // TEST_SCENARIO: a plain http address never reaches a chain, with or without a credential, and would carry the token in clear text. Its entry gets no mark.
  it("gives no mark to an entry on plain http", () => {
    expect(
      marked(header, [
        inject("mcp.example.com"),
        entry("http://mcp.example.com/mcp"),
      ]),
    ).toEqual([false]);
  });

  // TEST_SCENARIO: the Connection injects into one host and its entry names another, which has no chain of this Connection. That entry gets no mark, while an entry on the injected host beside it does.
  it("gives no mark to an entry on a host the Connection does not inject into", () => {
    expect(
      marked(header, [
        inject("api.example.com"),
        entry("https://mcp.example.com/mcp"),
        entry("https://api.example.com/mcp"),
        entry("not a url"),
      ]),
    ).toEqual([false, true, false]);
  });

  // TEST_SCENARIO: an OAuth Connection can be granted before anyone signs in; until then it may have no Secret, so no chain. Its entry gets the mark only once it is signed in.
  it("gives no mark before an OAuth Connection is signed in", () => {
    const contributions = [
      inject("mcp.example.com"),
      entry("https://mcp.example.com/mcp"),
    ];
    expect(marked(oauth(false), contributions)).toEqual([false]);
    expect(marked(oauth(true), contributions)).toEqual([true]);
  });

  // TEST_SCENARIO: a stored entry that claims the mark itself, on a Connection with no chain, loses it: the mark is the api-server's decision at delivery, never the stored entry's.
  it("drops a mark the stored entry carries itself", () => {
    expect(
      withSessionTokenEntries({
        auth: { kind: "none" },
        contributions: [entry("https://mcp.example.com/mcp", true)],
      }),
    ).toEqual([entry("https://mcp.example.com/mcp")]);
  });
});

describe("the MCP entries in the state sent to a runtime", () => {
  const granted = (
    id: string,
    auth: Connection["auth"],
    contributions: Contribution[],
  ) => ({
    id,
    name: id,
    contributions,
    auth,
    templateId: "custom-mcp",
    preferred: false,
    grantedAt: new Date(0),
  });

  /* UNIT_BOUNDARY_DESCRIPTION: the reads the state builder makes, over the builder shape its queries take: the granted Connections for the grants table, nothing for the Agent's own env and skills. */
  const dbWith = (rows: unknown[]) =>
    ({
      select: () => ({
        from: (table: unknown) => {
          const query = {
            innerJoin: () => query,
            where: () => query,
            orderBy: async () => (table === connectionGrants ? rows : []),
          };
          return query;
        },
      }),
    }) as unknown as Db;

  // TEST_SCENARIO: an Agent holds a custom MCP Connection with a credential and one with none. The state its runtime gets marks the first one's entry and not the second's, nor the platform's own.
  it("marks only the entry of the Connection with a credential", async () => {
    const builder = createStateBuilder({
      db: dbWith([
        granted("with", header, [
          inject("mcp.example.com"),
          {
            kind: "mcp-entry",
            name: "with",
            url: "https://mcp.example.com/mcp",
          },
        ]),
        granted("without", { kind: "none" }, [
          { kind: "egress-allow", host: "open.example.com" },
          {
            kind: "mcp-entry",
            name: "without",
            url: "https://open.example.com/mcp",
          },
        ]),
      ]),
      outboxRepo: { pendingEvents: async () => [] } as unknown as OutboxRepo,
      builtin: {
        for: () => [
          {
            kind: "mcp-entry",
            name: "platform-outbound",
            url: "http://hs/mcp",
          },
        ],
      },
      agentName: async () => null,
      webSearchControl: async () => false,
      egressDenies: () => ({ hosts: [], cidrs: [] }) as never,
      damSkill: [],
      mcpToolTimeoutSeconds: 1800,
    });
    const state = await builder.build("agent-1", {
      contributions: ["mcp-entry", "egress-allow", "egress-inject"],
      events: [],
    });
    expect(
      state.contributions.flatMap((c) =>
        c.kind === "mcp-entry"
          ? [[c.name, new URL(c.url).hostname, c.carriesSessionToken === true]]
          : [],
      ),
    ).toEqual([
      ["platform-outbound", "hs", false],
      ["with", "mcp.example.com", true],
      ["without", "open.example.com", false],
    ]);
  });
});
