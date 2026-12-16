// TEST_OVERVIEW: the in-cluster Sentry API through which Sentry's onboarding fills in an Agent's tool rules from its description, over HTTP, with the Connections service and its store behind it. Every request without the install's service token is refused. The read gives each tool with the description its server gives. A write lands as rules from the description, with the description's words as their reason, which the Agent's Connections show beside the tool access. Both group rules become Ask once from the description, so a tool the description does not name, one the server adds later included, asks once and then follows its remembered answer; a group rule is never looser than the Connection's own tool mode, and a group rule a person set wins unless it still equals the grant's starting access and nobody chose it, which the description replaces. A rule a person set equal to the description's stays theirs until they reset it to the description. A rule a person set is never overridden and keeps its remembered answer, and a description rule that stays the same keeps its own, even when only its words change. Writing again rewrites only rules from the description: a rule the description no longer names goes, and one whose mode changes loses its answer. A person's save of another rule leaves the description's rules theirs. A rule of a tool or an operation that is looser than the rule above it (the nearest rule a person set for a wider scope, its tool's for an operation and then its group's, or the Connection's tool mode where a person set none) is skipped and reported, so the call is decided as it was before the write, by the chart's policy in a real OPA; one as strict or stricter is written. A write for an Agent with Sentry off, for a Connection the Agent does not hold, or with rules the tool access cannot take, is refused with a reason, and each write reaches the security log. A person's save from a dialog that read the access before such a write is refused as a conflict and writes nothing; one that read the access as stored passes, also after a remembered answer or the person's own save.
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { Connection, GrantToolAccess } from "api-server-api";
import * as securityLogModule from "../../core/security-log.js";
import { createSentryApi } from "../../apps/sentry-api/app.js";
import { sentryToolRulesOf } from "../../modules/connections/compose.js";
import { buildCatalog } from "../../modules/connections/domain/catalog.js";
import { createConnectionTemplateRegistry } from "../../modules/connections/domain/connection-template.js";
const UNNAMED_READ = "Not named by this agent's description: allowed.";
const UNNAMED_OTHER = "Not named by this agent's description: asked once.";
import {
  fakeMcpToolLister,
  serviceHarness,
} from "../helpers/connections-service.js";
import {
  opaDecisionsOf,
  startOpa,
  toolAccessDataOfGrants,
} from "../helpers/opa.js";

const templates = createConnectionTemplateRegistry(buildCatalog({}));

const TOKEN = "sentry-service-token-of-the-install";

const TOOLS = [
  {
    name: "issue_read",
    readOnly: true,
    description: "Reads one issue of a repository.",
  },
  { name: "issue_write", readOnly: false },
  { name: "add_issue_comment", readOnly: false },
];

const ANSWERED_AT = new Date("2026-12-06T10:00:00Z");

const DESCRIBED = [
  {
    tool: "issue_read",
    operation: null,
    mode: "allow",
    reason: "Reads and triages the issues of the repository.",
  },
  {
    tool: "add_issue_comment",
    operation: null,
    mode: "block",
    reason: "Never comments on issues.",
  },
  {
    tool: "issue_write",
    operation: "label",
    mode: "allow",
    reason: "Labels issues by their area.",
  },
  {
    tool: "issue_write",
    operation: "close",
    mode: "block",
    reason: "Never closes issues.",
  },
] as const;

async function world(opts: { sentry?: boolean } = {}) {
  const h = serviceHarness({
    templates,
    brandName: "Platform",
    mcpToolLister: fakeMcpToolLister({ ok: true, tools: TOOLS }),
  });
  const id = await h.svc.createFromTemplate({
    templateId: "custom-mcp-none",
    authKind: "none",
    name: "github",
    url: "https://mcp.example.com/mcp",
    headerName: "X-Api-Key",
    value: "github-key",
  });
  await h.svc.setAgentConnections("agent-1", [id]);
  const connection: Connection = h.rows.get(id)!;
  const app = createSentryApi({
    token: TOKEN,
    agents: { list: () => Promise.reject(new Error("not in this test")) },
    toolRules: sentryToolRulesOf({
      agentOf: async (agentId) =>
        agentId === "agent-1"
          ? { owner: "owner", sentry: opts.sentry ?? true }
          : null,
      connectionOwnerOf: async (connectionId) =>
        h.rows.get(connectionId)?.ownerId ?? null,
      serviceFor: () => h.svc,
    }),
    companyPolicy: {
      read: () => Promise.reject(new Error("not in this test")),
      write: () => Promise.reject(new Error("not in this test")),
    },
    agentPolicy: {
      read: () => Promise.reject(new Error("not in this test")),
      write: () => Promise.reject(new Error("not in this test")),
    },
  });
  const path = `/internal/sentry/agents/agent-1/connections/${id}/tool-rules`;
  const put = (body: unknown, token: string | null = TOKEN) =>
    app.request(path, {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        ...(token !== null ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    });
  const get = (token: string | null = TOKEN) =>
    app.request("/internal/sentry/agents/agent-1/tool-rules", {
      headers: token !== null ? { authorization: `Bearer ${token}` } : {},
    });
  const grant = async () => {
    const listed = await h.svc.getAgentConnections("agent-1");
    return listed.connections.find((c) => c.connectionId === id)!;
  };
  const remember = (
    rule: { tool: string; operation?: string } | { group: "read" | "write" },
  ) =>
    h.grantAnswers.set(`${id}|agent-1`, [
      ...(h.grantAnswers.get(`${id}|agent-1`) ?? []),
      {
        ruleId: `answer-${JSON.stringify(rule)}`,
        connectionId: id,
        agentId: "agent-1",
        rule,
        verdict: "allow",
        answeredBy: "editor-1",
        answeredAt: ANSWERED_AT,
      },
    ]);
  const dataOf = () => {
    const held = h.grantAccess.get(`${id}|agent-1`) ?? null;
    return toolAccessDataOfGrants(
      {
        "agent-1": [
          {
            connection: h.rows.get(id)!,
            toolAccess: held,
            channels: null,
            answers: (h.grantAnswers.get(`${id}|agent-1`) ?? []).flatMap(
              (answer) =>
                answer.rule
                  ? [{ rule: answer.rule, verdict: answer.verdict }]
                  : [],
            ),
          },
        ],
      },
      (templateId) => templates.get(templateId),
    );
  };
  return { h, id, connection, app, put, get, grant, remember, dataOf };
}

async function verdictIn(
  opa: Awaited<ReturnType<typeof startOpa>>,
  w: Awaited<ReturnType<typeof world>>,
  tool: string,
  operations: string[] = [],
): Promise<string> {
  const grant = await w.grant();
  const data = toolAccessDataOfGrants(
    {
      "agent-1": [
        {
          connection: w.h.rows.get(w.id)!,
          toolAccess: grant.toolAccess ?? null,
          channels: null,
          answers: (grant.toolAnswers ?? []).map((answer) => ({
            rule: answer.rule,
            verdict: answer.verdict,
          })),
          origins: (grant.toolOrigins ?? []).map((o) => ({
            rule: o.rule,
            origin: o.origin,
            ...(o.reason ? { reason: o.reason } : {}),
          })),
        },
      ],
    },
    (templateId) => templates.get(templateId),
  );
  const decided = await opaDecisionsOf(opa, () => data).decide({
    agent: "agent-1",
    connection: w.id,
    host: "mcp.example.com",
    tool,
    operations,
    people: null,
  });
  return decided.kind === "decided" ? decided.verdict : decided.kind;
}

describe("the Sentry API's tool rules", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // TEST_SCENARIO: a request with no bearer, or with another token, is refused with 401 before anything is read or written, for both the read and the write.
  it("refuses a request without the service token", async () => {
    const w = await world();
    for (const token of [null, "someone-elses-token-of-16"]) {
      expect((await w.put({ rules: DESCRIBED }, token)).status).toBe(401);
      expect((await w.get(token)).status).toBe(401);
    }
    expect(
      (await w.grant()).toolOrigins?.some((o) => o.origin === "description"),
    ).toBe(false);
  });

  // TEST_SCENARIO: the onboarding writes four rules on a new grant, whose starting access is stored as the owner's rows. They land as rules from the description, with its words, beside the tool access; both group rules, still the starting access, become the description's: Allow for the read tools, Ask once for every other tool; the API's read shows the tools with the server's descriptions and the rules with their origin; and the security log names the write.
  it("writes rules from the description", async () => {
    const log = vi.spyOn(securityLogModule, "securityLog");
    const w = await world();
    expect((await w.grant()).toolOrigins).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ rule: { group: "write" }, origin: "user" }),
      ]),
    );
    const res = await w.put({ rules: DESCRIBED });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      written: 6,
      unchanged: 0,
      removed: 2,
      skipped: [],
    });

    const grant = await w.grant();
    expect(grant.toolAccess).toMatchObject({
      read: "allow",
      write: "ask_once",
      overrides: { issue_read: "allow", add_issue_comment: "block" },
      operations: { issue_write: { label: "allow", close: "block" } },
    });
    expect(grant.toolOrigins).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          rule: { tool: "issue_write", operation: "close" },
          origin: "description",
          reason: "Never closes issues.",
        }),
        expect.objectContaining({
          rule: { group: "write" },
          origin: "description",
          reason: UNNAMED_OTHER,
        }),
        expect.objectContaining({
          rule: { group: "read" },
          origin: "description",
          reason: UNNAMED_READ,
        }),
      ]),
    );

    const read = await (await w.get()).json();
    expect(read.connections).toEqual([
      expect.objectContaining({
        connection: w.id,
        name: "github",
        template: "custom-mcp-none",
        host: "mcp.example.com",
        tools: TOOLS,
        operations: {
          issue_write: ["close", "reopen", "assign", "label", "edit", "create"],
        },
        rules: expect.arrayContaining([
          {
            tool: "add_issue_comment",
            operation: null,
            mode: "block",
            origin: "description",
            reason: "Never comments on issues.",
          },
        ]),
      }),
    ]);
    expect(log).toHaveBeenCalledWith(
      "info",
      "connection.grant_access_update",
      expect.objectContaining({
        actorKind: "system",
        agentId: "agent-1",
        target: w.id,
        reason: "from-description",
      }),
    );
  });

  // TEST_SCENARIO: the owner set add_issue_comment to Ask once, and someone answered it. The description's block of the same tool is skipped: the rule stays the owner's, with its answer, and the API says which rule it skipped.
  it("leaves a rule a person set, and its answer, alone", async () => {
    const w = await world();
    const owners: GrantToolAccess = {
      read: "allow",
      write: "ask",
      overrides: { add_issue_comment: "ask_once" },
    };
    await w.h.svc.setGrantToolAccess({
      agentId: "agent-1",
      connectionId: w.id,
      access: owners,
    });
    w.remember({ tool: "add_issue_comment" });

    const res = await w.put({ rules: DESCRIBED });
    expect(await res.json()).toMatchObject({
      written: 5,
      skipped: [{ tool: "add_issue_comment", operation: null, origin: "user" }],
    });
    const grant = await w.grant();
    expect(grant.toolAccess?.overrides.add_issue_comment).toBe("ask_once");
    expect(grant.toolAnswers).toEqual([
      expect.objectContaining({ rule: { tool: "add_issue_comment" } }),
    ]);
    expect(
      grant.toolOrigins?.find(
        (o) => "tool" in o.rule && o.rule.tool === "add_issue_comment",
      ),
    ).toMatchObject({ origin: "user", setBy: "owner" });
  });

  // TEST_SCENARIO: a description rule of the close operation is Ask once and remembers an answer. Writing the same rules again, and then the same rule with other words, keeps the answer; the description dropping the label rule deletes it; a new mode of the close rule drops its answer.
  it("rewrites only its own rules, keeping the answer of an unchanged one", async () => {
    const w = await world();
    const asking = DESCRIBED.map((rule) =>
      rule.operation === "close" ? { ...rule, mode: "ask_once" } : rule,
    );
    await w.put({ rules: asking });
    w.remember({ tool: "issue_write", operation: "close" });

    expect(await (await w.put({ rules: asking })).json()).toMatchObject({
      written: 0,
      unchanged: 6,
      removed: 0,
    });
    const reworded = asking.map((rule) =>
      rule.operation === "close"
        ? { ...rule, reason: "Leaves closing issues to people." }
        : rule,
    );
    expect(await (await w.put({ rules: reworded })).json()).toMatchObject({
      written: 0,
      reworded: 1,
      unchanged: 5,
    });
    expect((await w.grant()).toolAnswers).toHaveLength(1);
    expect(
      (await w.grant()).toolOrigins?.find(
        (o) => "operation" in o.rule && o.rule.operation === "close",
      )?.reason,
    ).toBe("Leaves closing issues to people.");

    const withoutLabel = DESCRIBED.filter((rule) => rule.operation !== "label");
    expect(await (await w.put({ rules: withoutLabel })).json()).toMatchObject({
      written: 1,
      removed: 2,
    });
    const grant = await w.grant();
    expect(grant.toolAnswers).toEqual([]);
    expect(grant.toolAccess?.operations).toEqual({
      issue_write: { close: "block" },
    });
  });

  // TEST_SCENARIO: after the description's rules are in, the owner changes the close operation to Ask always in the tool access dialog, which sends the whole access back, normalized. That rule becomes the owner's; the others stay the description's, issue_read too, though its allow equals the read tools' rule and the save leaves it out.
  it("keeps its rules through a person's save of another rule", async () => {
    const w = await world();
    await w.put({ rules: DESCRIBED });
    const access = (await w.grant()).toolAccess!;
    await w.h.svc.setGrantToolAccess({
      agentId: "agent-1",
      connectionId: w.id,
      access: {
        ...access,
        operations: { issue_write: { label: "allow", close: "ask" } },
      },
    });
    const origins = (await w.grant()).toolOrigins ?? [];
    const originOf = (tool: string, operation?: string) =>
      origins.find(
        (o) =>
          "tool" in o.rule &&
          o.rule.tool === tool &&
          ("operation" in o.rule ? o.rule.operation : undefined) === operation,
      )?.origin;
    expect(originOf("issue_write", "close")).toBe("user");
    expect(originOf("issue_read")).toBe("description");
    expect(originOf("add_issue_comment")).toBe("description");
    expect(originOf("issue_write", "label")).toBe("description");
  });

  // TEST_SCENARIO: an Agent whose owner has not turned Sentry on gets no rules from its description: the write is refused with 409 and changes nothing.
  it("refuses a write for an Agent with Sentry off", async () => {
    const w = await world({ sentry: false });
    const res = await w.put({ rules: DESCRIBED });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("sentry-off");
    expect(
      (await w.grant()).toolOrigins?.some((o) => o.origin === "description"),
    ).toBe(false);
  });

  // TEST_SCENARIO: rules the tool access cannot take are refused with 400 and a reason, and nothing is written: an operation the tool does not have, a tool named twice, a mode no rule has, more than 500 rules, and an empty reason. A Connection the Agent does not hold is 404.
  it("refuses rules the tool access cannot take", async () => {
    const w = await world();
    const cases: unknown[] = [
      {
        rules: [
          {
            tool: "issue_write",
            operation: "merge",
            mode: "block",
            reason: "x",
          },
        ],
      },
      {
        rules: [
          { tool: "issue_read", operation: null, mode: "allow", reason: "x" },
          { tool: "issue_read", operation: null, mode: "block", reason: "y" },
        ],
      },
      {
        rules: [
          { tool: "issue_read", operation: null, mode: "ask", reason: "x" },
        ],
      },
      {
        rules: Array.from({ length: 501 }, (_, i) => ({
          tool: `tool_${i}`,
          operation: null,
          mode: "block",
          reason: "x",
        })),
      },
      {
        rules: [
          { tool: "issue_read", operation: null, mode: "allow", reason: " " },
        ],
      },
    ];
    for (const body of cases) {
      const res = await w.put(body);
      expect(res.status).toBe(400);
      expect((await res.json()).message).toEqual(expect.any(String));
    }
    expect(
      (await w.grant()).toolOrigins?.some((o) => o.origin === "description"),
    ).toBe(false);
    const elsewhere = await w.app.request(
      "/internal/sentry/agents/agent-1/connections/no-such/tool-rules",
      {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${TOKEN}`,
        },
        body: JSON.stringify({ rules: [] }),
      },
    );
    expect(elsewhere.status).toBe(404);
  });
});

describe("the group rules a write from the description sets", () => {
  // TEST_SCENARIO: a grant with no rule of its own on an allow-all Connection, as after its tool mode was set. The first write sets the read tools to Allow and every other tool to Ask once, from the description, each with its short reason, beside the four rules it names.
  it("allows the read tools and asks once for the others on an allow-all Connection", async () => {
    const w = await world();
    await w.h.svc.setToolMode({ id: w.id, mode: "allow-all" });
    expect((await w.grant()).toolOrigins ?? []).toEqual([]);
    const res = await w.put({ rules: DESCRIBED });
    expect(await res.json()).toMatchObject({ written: 6, filled: true });
    const grant = await w.grant();
    expect(grant.toolAccess).toMatchObject({
      read: "allow",
      write: "ask_once",
    });
    for (const [group, reason] of [
      ["read", UNNAMED_READ],
      ["write", UNNAMED_OTHER],
    ] as const)
      expect(
        grant.toolOrigins?.find(
          (o) => "group" in o.rule && o.rule.group === group,
        ),
      ).toMatchObject({ origin: "description", reason });
  });

  // TEST_SCENARIO: the owner set the read tools to Ask always and every other tool to Block, both other than the grant's starting access (Allow and Ask always); the description's write keeps both group rules the owner's, and writes only the rules it names that are no looser than them: its two Blocks. Its Allow of a read tool and of an operation of another tool are skipped.
  it("keeps an owner's group rules that differ from the starting access", async () => {
    const w = await world();
    await w.h.svc.setGrantToolAccess({
      agentId: "agent-1",
      connectionId: w.id,
      access: { read: "ask", write: "block", overrides: {} },
    });
    expect(await (await w.put({ rules: DESCRIBED })).json()).toMatchObject({
      written: 2,
      skipped: [
        {
          tool: "issue_read",
          operation: null,
          origin: "user",
          looserThan: { scope: "group", mode: "ask_always" },
        },
        {
          tool: "issue_write",
          operation: "label",
          origin: "user",
          looserThan: { scope: "group", mode: "block" },
        },
      ],
    });
    const grant = await w.grant();
    expect(grant.toolAccess).toMatchObject({ read: "ask", write: "block" });
    expect(grant.toolOrigins?.filter((o) => "group" in o.rule)).toEqual([
      expect.objectContaining({ origin: "user", setBy: "owner" }),
      expect.objectContaining({ origin: "user", setBy: "owner" }),
    ]);
  });

  // TEST_SCENARIO: a new grant starts with Allow for the read tools and Ask always for every other tool. The owner picks Ask always for every other tool by hand, the value it already has, and the save names that group as chosen. The next write from the description leaves the group rule the owner's, and the description's Allow of the label operation, looser than it, is skipped against that rule.
  it("keeps a group rule the owner chose equal to the starting access", async () => {
    const w = await world();
    const access = (await w.grant()).toolAccess!;
    await w.h.svc.setGrantToolAccess({
      agentId: "agent-1",
      connectionId: w.id,
      access,
      chosen: [{ group: "write" }],
    });
    const written = await (await w.put({ rules: DESCRIBED })).json();
    expect(written.skipped).toContainEqual({
      tool: "issue_write",
      operation: "label",
      origin: "user",
      looserThan: { scope: "group", mode: "ask_always" },
    });
    const grant = await w.grant();
    expect(grant.toolAccess).toMatchObject({ read: "allow", write: "ask" });
    const group = (name: "read" | "write") =>
      grant.toolOrigins?.find(
        (o) => "group" in o.rule && o.rule.group === name,
      );
    expect(group("write")).toMatchObject({ origin: "user", setBy: "owner" });
    expect(group("read")).toMatchObject({
      origin: "description",
      reason: UNNAMED_READ,
    });
  });

  // TEST_SCENARIO: nobody chose the group rules of a new grant; a save that changes only one tool's rule, from a client that names no chosen rule, leaves them so. The next write from the description replaces both with its own.
  it("replaces the starting group rules nobody chose", async () => {
    const w = await world();
    const access = (await w.grant()).toolAccess!;
    await w.h.svc.setGrantToolAccess({
      agentId: "agent-1",
      connectionId: w.id,
      access: { ...access, overrides: { new_tool: "block" } },
    });
    await w.put({ rules: DESCRIBED });
    const grant = await w.grant();
    expect(grant.toolAccess).toMatchObject({
      read: "allow",
      write: "ask_once",
    });
    expect(
      grant.toolOrigins?.find(
        (o) => "group" in o.rule && o.rule.group === "write",
      ),
    ).toMatchObject({ origin: "description", reason: UNNAMED_OTHER });
  });

  // TEST_SCENARIO: a read-only Connection blocks every tool that does not read. The description's group rule for those tools stays Block, never looser than the Connection, and the read tools are allowed; a tool the server adds later stays blocked.
  it("keeps a read-only Connection's write tools blocked", async () => {
    for (const regrant of [false, true]) {
      const w = await world();
      await w.h.svc.setToolMode({ id: w.id, mode: "read-only" });
      if (regrant) {
        await w.h.svc.setAgentConnections("agent-1", []);
        await w.h.svc.setAgentConnections("agent-1", [w.id]);
      }
      await w.put({ rules: DESCRIBED });
      expect((await w.grant()).toolAccess).toMatchObject({
        read: "allow",
        write: "block",
      });
    }
  });

  // TEST_SCENARIO: after the first write, the description named every tool listed, and the server adds new_tool. Its call asks, naming the group rule to remember; once that rule remembers an allow, the next call goes through, decided by the chart's policy in a real OPA.
  describe("a tool no rule names", () => {
    let opa: Awaited<ReturnType<typeof startOpa>>;
    beforeAll(async () => {
      opa = await startOpa();
    });
    afterAll(async () => {
      await opa.stop();
    });

    it("asks once, then follows its remembered answer", async () => {
      const w = await world();
      await w.h.svc.setToolMode({ id: w.id, mode: "allow-all" });
      await w.put({ rules: DESCRIBED });
      const decisions = opaDecisionsOf(opa, () => w.dataOf());
      const decide = () =>
        decisions.decide({
          agent: "agent-1",
          connection: w.id,
          host: "mcp.example.com",
          tool: "new_tool",
          operations: [],
          people: null,
        });
      const asked = await decide();
      expect(asked).toMatchObject({ kind: "decided", verdict: "ask" });
      w.remember({ group: "write" });
      expect(await decide()).toMatchObject({
        kind: "decided",
        verdict: "allow",
      });
    });
  });

  // TEST_SCENARIO: the group rules remember answers; writing the same rules again leaves both group rows, and their answers, as they were.
  it("keeps the group rows' answers through an unchanged write", async () => {
    const w = await world();
    await w.h.svc.setToolMode({ id: w.id, mode: "allow-all" });
    await w.put({ rules: DESCRIBED });
    w.remember({ group: "read" });
    w.remember({ group: "write" });
    expect(await (await w.put({ rules: DESCRIBED })).json()).toMatchObject({
      written: 0,
      unchanged: 6,
      removed: 0,
    });
    expect((await w.grant()).toolAnswers).toEqual([
      expect.objectContaining({ rule: { group: "read" } }),
      expect.objectContaining({ rule: { group: "write" } }),
    ]);
  });
});

describe("the description's rule under a person's rule", () => {
  const originOf = async (
    w: Awaited<ReturnType<typeof world>>,
    tool: string,
    operation?: string,
  ) =>
    ((await w.grant()).toolOrigins ?? []).find(
      (o) =>
        "tool" in o.rule &&
        o.rule.tool === tool &&
        ("operation" in o.rule ? o.rule.operation : undefined) === operation,
    );

  // TEST_SCENARIO: the description blocks closing issues; the owner allows it. The owner's rule keeps the description's rule beside it, so the dialog can reset to it; a save that resets the rule to the description's restores the description's rule, with its words.
  it("keeps the description's rule, and restores it on a reset", async () => {
    const w = await world();
    await w.put({ rules: DESCRIBED });
    const access = (await w.grant()).toolAccess!;
    const withClose = (close: "allow" | "block"): GrantToolAccess => ({
      ...access,
      operations: { issue_write: { label: "allow", close } },
    });
    await w.h.svc.setGrantToolAccess({
      agentId: "agent-1",
      connectionId: w.id,
      access: withClose("allow"),
    });
    expect(await originOf(w, "issue_write", "close")).toMatchObject({
      origin: "user",
      setBy: "owner",
      setAt: expect.any(String),
      described: { rule: "block", reason: "Never closes issues." },
    });
    await w.h.svc.setGrantToolAccess({
      agentId: "agent-1",
      connectionId: w.id,
      access: withClose("block"),
      resetToDescription: [{ tool: "issue_write", operation: "close" }],
    });
    const restored = await originOf(w, "issue_write", "close");
    expect(restored).toMatchObject({
      origin: "description",
      reason: "Never closes issues.",
    });
    expect(restored).not.toHaveProperty("described");
  });

  // TEST_SCENARIO: the owner set add_issue_comment to Ask once before the description named it. A write of the description keeps the owner's rule and notes the description's beside it; a later description that no longer names the tool forgets it.
  it("notes the description's rule on a person's rule it skips", async () => {
    const w = await world();
    await w.h.svc.setGrantToolAccess({
      agentId: "agent-1",
      connectionId: w.id,
      access: {
        read: "allow",
        write: "ask",
        overrides: { add_issue_comment: "ask_once" },
      },
    });
    await w.put({ rules: DESCRIBED });
    expect(await originOf(w, "add_issue_comment")).toMatchObject({
      origin: "user",
      described: { rule: "block", reason: "Never comments on issues." },
    });
    await w.put({
      rules: DESCRIBED.filter((rule) => rule.tool !== "add_issue_comment"),
    });
    expect(await originOf(w, "add_issue_comment")).not.toHaveProperty(
      "described",
    );
  });
});

describe("a person's rule equal to the description's", () => {
  let opa: Awaited<ReturnType<typeof startOpa>>;
  beforeAll(async () => {
    opa = await startOpa();
  });
  afterAll(async () => {
    await opa.stop();
  });

  const ALLOWS_COMMENTS = DESCRIBED.map((rule) =>
    rule.tool === "add_issue_comment"
      ? { ...rule, mode: "allow", reason: "Comments on issues." }
      : rule,
  );

  async function blocksComments() {
    const w = await world();
    await w.h.svc.setToolMode({ id: w.id, mode: "allow-all" });
    await w.put({ rules: DESCRIBED });
    return w;
  }

  async function saveComment(
    w: Awaited<ReturnType<typeof world>>,
    rule: GrantToolAccess["read"],
    choices: {
      chosen?: { tool: string }[];
      resetToDescription?: { tool: string }[];
    } = {},
  ) {
    const access = (await w.grant()).toolAccess!;
    await w.h.svc.setGrantToolAccess({
      agentId: "agent-1",
      connectionId: w.id,
      access: {
        ...access,
        overrides: { ...access.overrides, add_issue_comment: rule },
      },
      ...choices,
    });
  }

  const commentOrigin = async (w: Awaited<ReturnType<typeof world>>) =>
    ((await w.grant()).toolOrigins ?? []).find(
      (o) => "tool" in o.rule && o.rule.tool === "add_issue_comment",
    );

  // TEST_SCENARIO: the description blocks comments. The owner allows them, then blocks them again, from a client that sends no chosen rule. The Block stays the owner's, beside the description's Block, so when the description later allows comments the next write skips its rule, and the chart's policy in a real OPA still refuses a comment.
  it("stays the person's when the description later changes", async () => {
    const w = await blocksComments();
    await saveComment(w, "allow");
    await saveComment(w, "block");
    expect(await commentOrigin(w)).toMatchObject({
      origin: "user",
      described: { rule: "block", reason: "Never comments on issues." },
    });
    await w.put({ rules: ALLOWS_COMMENTS });
    expect(await verdictIn(opa, w, "add_issue_comment")).toBe("deny");
  });

  // TEST_SCENARIO: the owner picks Block for comments by hand, the Block the description already gave, as after a click away and back in the dialog or `--tool add_issue_comment=block`. The save names the rule as chosen, so it becomes the owner's in place, and the description's later Allow is skipped: a comment is still refused.
  it("becomes the person's when picked by hand, equal to the rule stored", async () => {
    const w = await blocksComments();
    await saveComment(w, "block", { chosen: [{ tool: "add_issue_comment" }] });
    expect(await commentOrigin(w)).toMatchObject({
      origin: "user",
      described: { rule: "block", reason: "Never comments on issues." },
    });
    await w.put({ rules: ALLOWS_COMMENTS });
    expect(await verdictIn(opa, w, "add_issue_comment")).toBe("deny");
  });

  // TEST_SCENARIO: the owner's Block of comments equals the description's, and the owner resets it to the description. It becomes the description's rule again, with its words, so the description's later Allow is written and a comment goes through.
  it("follows the description again once reset to it", async () => {
    const w = await blocksComments();
    await saveComment(w, "allow");
    await saveComment(w, "block");
    await saveComment(w, "block", {
      resetToDescription: [{ tool: "add_issue_comment" }],
    });
    expect(await commentOrigin(w)).toMatchObject({
      origin: "description",
      reason: "Never comments on issues.",
    });
    await w.put({ rules: ALLOWS_COMMENTS });
    expect(await verdictIn(opa, w, "add_issue_comment")).toBe("allow");
  });

  // TEST_SCENARIO: a client that names no chosen rule saves the access with the description's Block of comments as it is. The rule stays the description's, so the description's later Allow is written and a comment goes through.
  it("stays the description's through a save that leaves it as it is", async () => {
    const w = await blocksComments();
    await saveComment(w, "block");
    expect(await commentOrigin(w)).toMatchObject({ origin: "description" });
    await w.put({ rules: ALLOWS_COMMENTS });
    expect(await verdictIn(opa, w, "add_issue_comment")).toBe("allow");
  });
});

describe("a rule from the description looser than the rule above it", () => {
  let opa: Awaited<ReturnType<typeof startOpa>>;
  beforeAll(async () => {
    opa = await startOpa();
  });
  afterAll(async () => {
    await opa.stop();
  });

  const allow = (tool: string, operation: string | null = null) => ({
    tool,
    operation,
    mode: "allow",
    reason: "The description allows it.",
  });

  const verdictOf = (
    w: Awaited<ReturnType<typeof world>>,
    tool: string,
    operations: string[] = [],
  ) => verdictIn(opa, w, tool, operations);

  // TEST_SCENARIO: the owner blocked issue_write. The description allows its label operation. The rule is skipped and reported with the owner's rule it was looser than, nothing is stored for the operation, and a label call stays refused.
  it("skips an operation's rule looser than the owner's rule of its tool", async () => {
    const w = await world();
    await w.h.svc.setGrantToolAccess({
      agentId: "agent-1",
      connectionId: w.id,
      access: {
        read: "allow",
        write: "ask",
        overrides: { issue_write: "block" },
      },
    });
    const res = await w.put({ rules: [allow("issue_write", "label")] });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      written: 2,
      skipped: [
        {
          tool: "issue_write",
          operation: "label",
          origin: "user",
          looserThan: { scope: "tool", mode: "block" },
        },
      ],
    });
    const grant = await w.grant();
    expect(grant.toolAccess?.overrides).toEqual({ issue_write: "block" });
    expect(grant.toolAccess?.operations).toBeUndefined();
    expect(await verdictOf(w, "issue_write", ["label"])).toBe("deny");
  });

  // TEST_SCENARIO: the owner set every other tool to Block. The description allows add_issue_comment, and the label operation of issue_write. Both are skipped, each naming the owner's group rule, and both calls stay refused.
  it("skips a tool's and an operation's rule looser than the owner's rule of every other tool", async () => {
    const w = await world();
    await w.h.svc.setGrantToolAccess({
      agentId: "agent-1",
      connectionId: w.id,
      access: { read: "allow", write: "block", overrides: {} },
    });
    const res = await w.put({
      rules: [allow("add_issue_comment"), allow("issue_write", "label")],
    });
    const looserThan = { scope: "group", mode: "block" };
    expect(await res.json()).toMatchObject({
      skipped: [
        {
          tool: "add_issue_comment",
          operation: null,
          origin: "user",
          looserThan,
        },
        {
          tool: "issue_write",
          operation: "label",
          origin: "user",
          looserThan,
        },
      ],
    });
    const grant = await w.grant();
    expect(grant.toolAccess).toMatchObject({ write: "block", overrides: {} });
    expect(grant.toolAccess?.operations).toBeUndefined();
    expect(await verdictOf(w, "add_issue_comment")).toBe("deny");
    expect(await verdictOf(w, "issue_write", ["label"])).toBe("deny");
  });

  // TEST_SCENARIO: a read-only Connection, whose grant has no rule of its own. The description allows a tool that writes, and a tool that reads. The first is skipped, naming the Connection's tool mode, and its call stays refused; the second is written.
  it("skips a rule looser than a read-only Connection's tool mode", async () => {
    const w = await world();
    await w.h.svc.setToolMode({ id: w.id, mode: "read-only" });
    const res = await w.put({
      rules: [allow("add_issue_comment"), allow("issue_read")],
    });
    expect(await res.json()).toMatchObject({
      written: 3,
      filled: true,
      skipped: [
        {
          tool: "add_issue_comment",
          operation: null,
          origin: null,
          looserThan: { scope: "connection", mode: "block" },
        },
      ],
    });
    const grant = await w.grant();
    expect(grant.toolAccess).toMatchObject({
      read: "allow",
      write: "block",
      overrides: { issue_read: "allow" },
    });
    expect(await verdictOf(w, "add_issue_comment")).toBe("deny");
    expect(await verdictOf(w, "issue_read")).toBe("allow");
  });

  // TEST_SCENARIO: a needs-approval Connection asks for every tool that does not read. The description's Allow of such a tool is skipped, and its Ask once and its Block are written.
  it("skips an Allow under a needs-approval Connection, and writes an Ask once and a Block", async () => {
    const w = await world();
    await w.h.svc.setToolMode({ id: w.id, mode: "needs-approval" });
    const res = await w.put({
      rules: [
        allow("add_issue_comment"),
        { ...allow("issue_write", "label"), mode: "ask_once" },
        { ...allow("issue_write", "close"), mode: "block" },
      ],
    });
    expect(await res.json()).toMatchObject({
      written: 4,
      skipped: [
        {
          tool: "add_issue_comment",
          operation: null,
          origin: null,
          looserThan: { scope: "connection", mode: "ask_always" },
        },
      ],
    });
    expect(await verdictOf(w, "add_issue_comment")).toBe("ask");
    expect(await verdictOf(w, "issue_write", ["close"])).toBe("deny");
  });

  // TEST_SCENARIO: the owner allowed issue_write and blocked every other tool. The description's rules of its operations follow the nearest rule a person set, the tool's: an Allow and a Block of one operation are both written.
  it("writes an operation's rule no looser than the owner's rule of its tool", async () => {
    const w = await world();
    await w.h.svc.setGrantToolAccess({
      agentId: "agent-1",
      connectionId: w.id,
      access: {
        read: "allow",
        write: "block",
        overrides: { issue_write: "allow" },
      },
    });
    const res = await w.put({
      rules: [
        allow("issue_write", "label"),
        { ...allow("issue_write", "close"), mode: "block" },
      ],
    });
    expect(await res.json()).toMatchObject({ written: 3, skipped: [] });
    expect((await w.grant()).toolAccess?.operations).toEqual({
      issue_write: { label: "allow", close: "block" },
    });
    expect(await verdictOf(w, "issue_write", ["label"])).toBe("allow");
    expect(await verdictOf(w, "issue_write", ["close"])).toBe("deny");
  });

  // TEST_SCENARIO: the description's Allow of the label operation is stored, then the owner blocks the whole tool, in a save that keeps the operation's rule as the dialog showed it. The label call is refused at once, by the policy; the next write of the same description skips the rule and deletes the stored one.
  it("stops deciding once the owner sets a stricter rule of the tool, and is deleted by the next write", async () => {
    const w = await world();
    await w.put({ rules: [allow("issue_write", "label")] });
    expect(await verdictOf(w, "issue_write", ["label"])).toBe("allow");
    const access = (await w.grant()).toolAccess!;
    await w.h.svc.setGrantToolAccess({
      agentId: "agent-1",
      connectionId: w.id,
      access: { ...access, overrides: { issue_write: "block" } },
    });
    expect((await w.grant()).toolAccess?.operations).toEqual({
      issue_write: { label: "allow" },
    });
    expect(await verdictOf(w, "issue_write", ["label"])).toBe("deny");

    const res = await w.put({ rules: [allow("issue_write", "label")] });
    expect(await res.json()).toMatchObject({
      written: 0,
      removed: 1,
      skipped: [
        {
          tool: "issue_write",
          operation: "label",
          origin: "user",
          looserThan: { scope: "tool", mode: "block" },
        },
      ],
    });
    expect((await w.grant()).toolAccess?.operations).toBeUndefined();
    expect(await verdictOf(w, "issue_write", ["label"])).toBe("deny");
  });

  // TEST_SCENARIO: the owner set issue_write to Ask always. The description's Ask once of its label operation is as strict in the order of the rules, so it is written and asks. Once it remembers an allow it would be looser than the owner's rule, so the policy stops reading it and the call still asks.
  it("writes an Ask once under the owner's Ask always, whose remembered allow does not open the call", async () => {
    const w = await world();
    await w.h.svc.setGrantToolAccess({
      agentId: "agent-1",
      connectionId: w.id,
      access: {
        read: "allow",
        write: "ask",
        overrides: { issue_write: "ask" },
      },
    });
    const res = await w.put({
      rules: [{ ...allow("issue_write", "label"), mode: "ask_once" }],
    });
    expect(await res.json()).toMatchObject({ written: 3, skipped: [] });
    expect(await verdictOf(w, "issue_write", ["label"])).toBe("ask");
    w.remember({ tool: "issue_write", operation: "label" });
    expect(await verdictOf(w, "issue_write", ["label"])).toBe("ask");
  });
});

describe("a save from a dialog older than the stored rules", () => {
  const CHANGED =
    "The tool access changed since you opened it. Review it and save again.";
  const ALLOWS_COMMENTS = DESCRIBED.map((rule) =>
    rule.tool === "add_issue_comment" ? { ...rule, mode: "allow" } : rule,
  );

  const withRule = (
    access: GrantToolAccess,
    tool: string,
    rule: GrantToolAccess["read"],
  ): GrantToolAccess => ({
    ...access,
    overrides: { ...access.overrides, [tool]: rule },
  });

  const save = (
    w: Awaited<ReturnType<typeof world>>,
    access: GrantToolAccess,
    startedFrom?: GrantToolAccess,
  ) =>
    w.h.svc.setGrantToolAccess({
      agentId: "agent-1",
      connectionId: w.id,
      access,
      ...(startedFrom ? { startedFrom } : {}),
    });

  const commentRule = async (w: Awaited<ReturnType<typeof world>>) => ({
    mode: (await w.grant()).toolAccess!.overrides.add_issue_comment,
    origin: ((await w.grant()).toolOrigins ?? []).find(
      (o) => "tool" in o.rule && o.rule.tool === "add_issue_comment",
    )?.origin,
  });

  // TEST_SCENARIO: the owner opens the dialog while the description allows comments. The description is written again and blocks them. The owner blocks issue_write and saves from the dialog as it was read: the save is refused as a conflict, and comments stay blocked by the description, with no issue_write rule written. The same save from a client that sends no starting access goes through, as before.
  it("refuses a save whose starting access the description changed since", async () => {
    const w = await world();
    await w.h.svc.setToolMode({ id: w.id, mode: "allow-all" });
    await w.put({ rules: ALLOWS_COMMENTS });
    const opened = (await w.grant()).toolAccess!;
    expect(opened.overrides.add_issue_comment).toBe("allow");
    await w.put({ rules: DESCRIBED });

    const edited = withRule(opened, "issue_write", "block");
    await expect(save(w, edited, opened)).rejects.toMatchObject({
      code: "CONFLICT",
      message: CHANGED,
    });
    expect(await commentRule(w)).toEqual({
      mode: "block",
      origin: "description",
    });
    expect((await w.grant()).toolAccess!.overrides.issue_write).toBeUndefined();

    await save(w, edited);
    expect(await commentRule(w)).toEqual({ mode: "allow", origin: "user" });
  });

  // TEST_SCENARIO: the owner opens the dialog on the description's rules, and an Ask once answer of every other tool is remembered meanwhile. The access is as it was read, so the save passes.
  it("takes a save after an answer given since it read the access", async () => {
    const w = await world();
    await w.put({ rules: DESCRIBED });
    const opened = (await w.grant()).toolAccess!;
    w.remember({ group: "write" });
    await save(w, withRule(opened, "issue_write", "block"), opened);
    expect((await w.grant()).toolAccess!.overrides.issue_write).toBe("block");
  });

  // TEST_SCENARIO: a new grant, whose starting access no description has touched, takes its first save from the access as read; read again, a second save right after it passes too.
  it("takes a new grant's first save, and a save right after it", async () => {
    const w = await world();
    const opened = (await w.grant()).toolAccess!;
    await save(w, withRule(opened, "issue_write", "block"), opened);
    const reread = (await w.grant()).toolAccess!;
    await save(w, withRule(reread, "add_issue_comment", "block"), reread);
    expect((await w.grant()).toolAccess!.overrides).toEqual({
      issue_write: "block",
      add_issue_comment: "block",
    });
  });
});
