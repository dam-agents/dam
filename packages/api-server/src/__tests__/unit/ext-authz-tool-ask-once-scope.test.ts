// TEST_OVERVIEW: how far one remembered answer of an Ask once rule reaches, at the tool-access gate with the chart's policy in a real OPA. An answer belongs to one rule of one grant: one Agent, one Connection, and one tool, one operation of a tool, or one group of tools. A call that another rule decides still asks when that rule is Ask once without an answer, and names only its own rule, whether the other rule is another operation of the same tool, another tool, the same rule on another Agent's grant of the same Connection, or the same rule on the Agent's grant of another Connection. An answer is not tied to a person: it was given for the rule, so it holds for a later call whoever that call acts for.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Connection, GrantToolAccess } from "api-server-api";
import {
  createToolAccessGate,
  type ToolAccessGateOutcome,
} from "../../modules/approvals/services/tool-access-gate.js";
import {
  heldToolAccess,
  toolAccessFor,
} from "../../modules/connections/domain/tool-access.js";
import {
  opaDecisionsOf,
  startOpa,
  testRuleIdOf,
  toolAccessDataOfGrants,
  type AnsweredGrant,
  type RunningOpa,
  type TestToolAnswer,
} from "../helpers/opa.js";

const HOST = "mcp.example.com";

const template = {
  toolAccess: { readTools: ["notes_search", "notes_read"] },
  defaultToolMode: "read-only" as const,
  authKind: "oauth" as const,
  contributions: [
    { kind: "mcp-entry" as const, name: "notes", url: `https://${HOST}/mcp` },
  ],
};
const templateOf = (templateId: string) =>
  templateId === "notes" ? template : undefined;

function connectionOf(id: string): Connection {
  return {
    id,
    ownerId: "user-1",
    templateId: "notes",
    name: `${id}-name`,
    inputs: {},
    auth: {
      kind: "oauth",
      clientId: "cid",
      scopes: [],
      accessTokenRef: { storeId: "test", path: id, field: "access_token" },
    },
    contributions: [
      {
        kind: "egress-inject",
        host: HOST,
        headerName: "Authorization",
        valueFormat: "Bearer {value}",
      },
      { kind: "mcp-entry", name: id, url: `https://${HOST}/mcp` },
    ],
  } as unknown as Connection;
}

function grantOf(
  id: string,
  access: GrantToolAccess,
  answers: readonly TestToolAnswer[] = [],
): AnsweredGrant {
  return {
    connection: connectionOf(id),
    toolAccess: access,
    channels: null,
    answers,
  };
}

let opa: RunningOpa;
beforeAll(async () => {
  opa = await startOpa();
});
afterAll(async () => {
  await opa.stop();
});

/* UNIT_BOUNDARY_DESCRIPTION: the outcome of one `tools/call` by agent-1, with every Agent's grants and answers in the policy's data: "pass", "hold <Connection> [<rule ids>]", "refuse denied-before" or "refuse blocked". */
async function check(
  install: Readonly<Record<string, readonly AnsweredGrant[]>>,
  tool: string,
  args: Record<string, unknown> = {},
  named: string | null = null,
  people: { sub: string; username: string; roles: string[] }[] = [],
): Promise<string> {
  const own = install["agent-1"]!;
  const gate = createToolAccessGate({
    connections: {
      forAgent: async () => ({
        limiting: (r) => toolAccessFor(own, templateOf, r),
        held: () => heldToolAccess(own, templateOf),
        granted: (id) => own.some((grant) => grant.connection.id === id),
      }),
    },
    decisions: opaDecisionsOf(opa, () =>
      toolAccessDataOfGrants(install, templateOf),
    ),
    people: { of: async () => people },
  });
  const outcome: ToolAccessGateOutcome = await gate.check({
    agentId: "agent-1",
    identity: { ownerSub: "user-1", agentId: "agent-1" } as never,
    via: undefined,
    host: HOST,
    tls: true,
    tlsHost: HOST,
    method: "POST",
    path: "/mcp",
    connectionId: named,
    body: {
      sent: true,
      partial: false,
      bytes: new TextEncoder().encode(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: tool, arguments: args },
        }),
      ),
    },
  });
  if (outcome.kind === "pass") return "pass";
  if (outcome.kind === "hold")
    return `hold ${outcome.toolCall.connection.connectionId} [${outcome.toolCall.askOnceRules.join(",")}]`;
  const message = JSON.parse(outcome.response.body).error.message as string;
  return message.includes("was denied before")
    ? "refuse denied-before"
    : message.includes("is blocked")
      ? "refuse blocked"
      : "refuse other";
}

const allowAll: GrantToolAccess = {
  read: "allow",
  write: "allow",
  overrides: {},
};
const close = { method: "update", issue_number: 7, state: "closed" };
const label = { method: "update", issue_number: 7, labels: ["bug"] };

describe("one remembered answer reaches its own rule only", () => {
  // TEST_SCENARIO: issue_write's close and label operations are both Ask once; close remembers an allow. A close passes; a label still asks and names only the label rule; with close remembering a deny instead, a label still asks and a close is refused as denied before.
  it("never decides another operation of the same tool", async () => {
    const access: GrantToolAccess = {
      ...allowAll,
      operations: { issue_write: { close: "ask_once", label: "ask_once" } },
    };
    const labelRule = testRuleIdOf("agent-1", "conn-a", {
      tool: "issue_write",
      operation: "label",
    });
    const closed = (verdict: "allow" | "deny") => ({
      "agent-1": [
        grantOf("conn-a", access, [
          { rule: { tool: "issue_write", operation: "close" }, verdict },
        ]),
      ],
    });
    expect(await check(closed("allow"), "issue_write", close)).toBe("pass");
    expect(await check(closed("allow"), "issue_write", label)).toBe(
      `hold conn-a [${labelRule}]`,
    );
    expect(await check(closed("deny"), "issue_write", label)).toBe(
      `hold conn-a [${labelRule}]`,
    );
    expect(await check(closed("deny"), "issue_write", close)).toBe(
      "refuse denied-before",
    );
  });

  // TEST_SCENARIO: notes_write and notes_delete each have their own Ask once rule; notes_write remembers an allow, then a deny. notes_delete still asks and names only its own rule.
  it("never decides another tool", async () => {
    const access: GrantToolAccess = {
      ...allowAll,
      overrides: { notes_write: "ask_once", notes_delete: "ask_once" },
    };
    const deleteRule = testRuleIdOf("agent-1", "conn-a", {
      tool: "notes_delete",
    });
    for (const verdict of ["allow", "deny"] as const) {
      const install = {
        "agent-1": [
          grantOf("conn-a", access, [
            { rule: { tool: "notes_write" }, verdict },
          ]),
        ],
      };
      expect(await check(install, "notes_delete")).toBe(
        `hold conn-a [${deleteRule}]`,
      );
      expect(await check(install, "notes_write")).toBe(
        verdict === "allow" ? "pass" : "refuse denied-before",
      );
    }
  });

  // TEST_SCENARIO: agent-2 holds the same Connection with the same Ask once rule and remembers an allow for it; agent-1's rule has no answer, so agent-1's call asks and names agent-1's rule.
  it("never decides another Agent's grant of the same Connection", async () => {
    const access: GrantToolAccess = { ...allowAll, write: "ask_once" };
    const install = {
      "agent-1": [grantOf("conn-a", access)],
      "agent-2": [
        grantOf("conn-a", access, [
          { rule: { group: "write" }, verdict: "allow" },
        ]),
      ],
    };
    expect(await check(install, "notes_write")).toBe(
      `hold conn-a [${testRuleIdOf("agent-1", "conn-a", { group: "write" })}]`,
    );
  });

  // TEST_SCENARIO: agent-1 holds two Connections of the same Template on one host, each with the rule of every other tool Ask once; conn-a remembers an allow, conn-b nothing. A call naming conn-b asks for conn-b, a call naming conn-a passes, and a call naming neither, which either grant could serve, asks for conn-b's rule alone.
  it("never decides the same rule on another Connection", async () => {
    const access: GrantToolAccess = { ...allowAll, write: "ask_once" };
    const install = {
      "agent-1": [
        grantOf("conn-a", access, [
          { rule: { group: "write" }, verdict: "allow" },
        ]),
        grantOf("conn-b", access),
      ],
    };
    const bRule = testRuleIdOf("agent-1", "conn-b", { group: "write" });
    expect(await check(install, "notes_write", {}, "conn-b")).toBe(
      `hold conn-b [${bRule}]`,
    );
    expect(await check(install, "notes_write", {}, "conn-a")).toBe("pass");
    expect(await check(install, "notes_write")).toBe(`hold conn-b [${bRule}]`);
  });

  // TEST_SCENARIO: the Agent's rule of every other tool is Ask once and remembers an allow, then a deny, given by the owner. A later call acting for bob, a tester, and one acting for nobody follow the same answer: the answer belongs to the rule, not to the person the asked call acted for.
  it("holds for a call made for anyone", async () => {
    const access: GrantToolAccess = { ...allowAll, write: "ask_once" };
    const bob = [{ sub: "bob-sub", username: "bob", roles: ["tester"] }];
    for (const [verdict, expected] of [
      ["allow", "pass"],
      ["deny", "refuse denied-before"],
    ] as const) {
      const install = {
        "agent-1": [
          grantOf("conn-a", access, [
            { rule: { group: "write" }, verdict, answeredBy: "user-1" },
          ]),
        ],
      };
      expect(await check(install, "notes_write", {}, null, bob)).toBe(expected);
      expect(await check(install, "notes_write")).toBe(expected);
    }
  });
});
