// TEST_OVERVIEW: which Connections a Restricted Agent may hold and which hosts each opens there: a Connection the operators' list allows opens only the hosts its entry names, a Connection the list does not name is refused, and a custom MCP server is held only inside the organization and opens no host. On a Restricted Agent a tool that is not a read tool asks where its rule would allow it, and the egress gate's tool-access policy gives every tool the rule the grant's shown tool access gives it.
import {
  toolModeSchema,
  toolRuleSchema,
  type Connection,
  type GrantToolAccess,
  type ToolRule,
  toolEntryOf,
  writesAsk,
} from "api-server-api";
import { describe, expect, it } from "vitest";

import {
  restrictedConnectionOpens,
  restrictedConnectionVerdict,
} from "../../modules/connections/domain/restricted-connections.js";
import {
  grantAccessOf,
  limitsToolCalls,
  readToolsOf,
  toolAccessGrantOf,
} from "../../modules/connections/domain/tool-access.js";
import {
  callOf,
  questionOf,
  toolAccessPolicy,
} from "../helpers/tool-access-policy.js";

const connection = (
  templateId: string,
  contributions: Connection["contributions"],
) => ({ templateId, contributions });

const allow = (host: string) => ({ kind: "egress-allow" as const, host });

const ENTRIES = [{ template: "custom-header", hosts: ["api.weather.test"] }];
const INSIDE = ["wiki.corp.example"];

describe("a Restricted Agent's Connections", () => {
  // TEST_SCENARIO: a Connection of a listed Template is held when it names a listed host, and opens that host only; one that names no listed host, or whose Template is not listed, is refused as not allowed.
  it("holds a listed Connection and opens only its listed hosts", () => {
    const weather = restrictedConnectionVerdict(
      connection("custom-header", [
        allow("api.weather.test"),
        allow("cdn.weather.test"),
      ]),
      ENTRIES,
      INSIDE,
    );
    expect(restrictedConnectionOpens(weather, "api.weather.test")).toBe(true);
    expect(restrictedConnectionOpens(weather, "cdn.weather.test")).toBe(false);
    expect(
      restrictedConnectionVerdict(
        connection("custom-header", [allow("api.news.test")]),
        ENTRIES,
        INSIDE,
      ),
    ).toEqual({ allowed: false, reason: "not-allowed" });
    expect(
      restrictedConnectionVerdict(
        connection("github", [allow("api.weather.test")]),
        ENTRIES,
        INSIDE,
      ),
    ).toEqual({ allowed: false, reason: "not-allowed" });
  });

  // TEST_SCENARIO: a custom MCP server inside the organization is held and opens no host of its own; one whose server is outside is refused, whatever the operators' list says.
  it("holds a custom MCP server only inside the organization", () => {
    const mcp = (host: string) =>
      connection("custom-mcp-none", [
        allow(host),
        { kind: "mcp-entry", name: "notes", url: `https://${host}/mcp` },
      ]);
    const inside = restrictedConnectionVerdict(
      mcp("wiki.corp.example"),
      ENTRIES,
      INSIDE,
    );
    expect(inside).toEqual({ allowed: true, opens: [] });
    expect(restrictedConnectionOpens(inside, "wiki.corp.example")).toBe(false);
    expect(
      restrictedConnectionVerdict(mcp("httpbin.org"), ENTRIES, INSIDE),
    ).toEqual({ allowed: false, reason: "mcp-outside" });
  });

  // TEST_SCENARIO: every tool that is not a read tool asks where its rule allows it, an override included; a read tool and a block keep their rule.
  it("makes every write ask", () => {
    expect(
      writesAsk(
        {
          read: "allow",
          write: "allow",
          overrides: { search: "allow", delete: "allow", drop: "block" },
        },
        ["search"],
      ),
    ).toEqual({
      read: "allow",
      write: "ask",
      overrides: { search: "allow", delete: "ask", drop: "block" },
    });
  });

  // TEST_SCENARIO: a rule for some calls of a tool may allow them. On a Restricted Agent such a rule of a write tool asks, and one of a read tool stays.
  it("makes the writes an argument rule allows ask", () => {
    const some = (rule: ToolRule) => ({
      when: [
        { matchExpressions: [{ key: "a", operator: "Exists" as const }], rule },
      ],
    });
    const overrides = { search: some("allow"), push: some("allow") };
    expect(
      writesAsk({ read: "allow", write: "block", overrides }, ["search"])
        .overrides,
    ).toEqual({ search: some("allow"), push: some("ask") });
  });

  // TEST_SCENARIO: a Connection to an MCP server without auth injects no credential, so only a Restricted Agent's gateway reads its requests. Its grant is still placed on the server's host, so a write tool asks on a Restricted Agent and passes on any other.
  it("limits the calls to an MCP server without auth", async () => {
    const host = "wiki.corp.example";
    const grant = toolAccessGrantOf(
      {
        connection: {
          ...connection("custom-mcp-none", [
            { kind: "mcp-entry", name: "notes", url: `https://${host}/mcp` },
          ]),
          id: "c",
          name: "notes",
          auth: { kind: "none" },
        } as unknown as Connection,
        toolAccess: null,
        channels: null,
      },
      null,
    );
    const decideOn = (restricted: boolean) =>
      toolAccessPolicy.decide(
        questionOf(host, [grant], [callOf("write")], { restricted }),
        { owner: "user-1", agent: "agent-1" },
      );
    expect((await decideOn(true)).outcome).toBe("hold");
    expect((await decideOn(false)).outcome).toBe("pass");
  });

  // TEST_SCENARIO: for every tool access of one grant, stored on the grant or taken from each tool mode of its Connection or, when the Connection has none, of its Template, with read tools from the Template's list or from the Connection's own tool list, on a Restricted Agent and on any other, the policy gives each tool, a read tool and a write tool with an override and without, the rule the tool access shown for the grant gives it, and asks for the body exactly where that shown tool access limits tool calls.
  it("shows each tool the rule the egress gate gives it", async () => {
    const decisionOf = {
      allow: { outcome: "pass" },
      ask: { outcome: "hold" },
      block: { outcome: "refuse", refusal: "blocked" },
    };
    const host = "mcp.example.com";
    const tools = [
      { name: "search", readOnly: true },
      { name: "fetch", readOnly: false },
      { name: "delete", readOnly: false },
    ];
    const rules = toolRuleSchema.options;
    const modes = [null, ...toolModeSchema.options];
    const overrides = [
      {},
      ...rules.map((rule) => ({ search: rule, delete: rule })),
    ];
    const storedAccesses: (GrantToolAccess | null)[] = [
      null,
      ...rules.flatMap((read) =>
        rules.flatMap((write) =>
          overrides.map((overrides) => ({ read, write, overrides })),
        ),
      ),
    ];
    for (const restricted of [false, true])
      for (const stored of storedAccesses)
        for (const mode of modes)
          for (const defaultToolMode of modes)
            for (const readTools of [undefined, ["search", "fetch"]]) {
              const template = {
                defaultToolMode: defaultToolMode ?? undefined,
                toolAccess: readTools && { readTools },
                authKind: "oauth" as const,
                contributions: [],
              };
              const granted = {
                connection: {
                  ...connection("notes", []),
                  id: "c",
                  name: "notes",
                  auth: { kind: "none" },
                  toolAccess: mode && {
                    mode,
                    tools,
                    listedAt: null,
                    listError: null,
                  },
                } as unknown as Connection,
                toolAccess: stored,
                channels: null,
              };
              const reads = readToolsOf(granted.connection, template);
              const access = grantAccessOf(granted, template);
              const shown = restricted ? writesAsk(access, reads) : access;
              const grant = {
                ...toolAccessGrantOf(granted, template),
                hosts: { server: host, mcp: host, template: null, injects: [] },
              };
              const decide = (tool?: string) =>
                toolAccessPolicy.decide(
                  questionOf(host, [grant], tool ? [callOf(tool)] : undefined, {
                    restricted,
                  }),
                  { owner: "user-1", agent: "agent-1" },
                );
              expect((await decide()).outcome).toBe(
                limitsToolCalls(shown) ? "read-body" : "pass",
              );
              for (const tool of ["search", "fetch", "delete", "write"])
                expect(await decide(tool)).toMatchObject(
                  decisionOf[
                    toolEntryOf(shown, tool).rule ??
                      (reads.includes(tool) ? shown.read : shown.write)
                  ],
                );
            }
  });
});
