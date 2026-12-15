// TEST_OVERVIEW: Ask once at the ext_authz gate, decided by the chart's policy in a real OPA. A tool rule set to Ask once asks on the first call, as a tool-call approval that names the rules its answer is remembered for. The answer releases the held call at once, and identical calls waiting on the same approval with it, and the approvals service writes it as the rule's remembered answer, with who gave it, which reaches the policy's data like any other change and the security log. A later call follows the answer without asking: a remembered allow goes on to the egress rules, a remembered deny is refused with a text that says it was denied before. Choosing Ask again clears the answer, and the next call asks. A rule set to Ask always asks on every call and remembers nothing. A rule of one operation of a tool asks once the same way, and the tool's other operations keep their own rules; a refusal and the approval name the operation that decided them.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type {
  Connection,
  GrantToolAccess,
  ToolAnswerRule,
} from "api-server-api";
import * as securityLogModule from "../../core/security-log.js";
import { createExtAuthzGate } from "../../modules/approvals/services/ext-authz-gate.js";
import { createApprovalsService } from "../../modules/approvals/services/approvals-service.js";
import { createToolAccessGate } from "../../modules/approvals/services/tool-access-gate.js";
import type { GatewayBody } from "../../modules/approvals/domain/check-body.js";
import {
  heldToolAccess,
  toolAccessFor,
} from "../../modules/connections/domain/tool-access.js";
import {
  makeFakeApprovalsBus,
  makeFakeApprovalsRepo,
  noToolCallLabels,
} from "../helpers/approvals-fakes.js";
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

function bodyOf(value: unknown): GatewayBody {
  return {
    sent: true,
    partial: false,
    bytes: new TextEncoder().encode(JSON.stringify(value)),
  };
}

function toolCall(name: string, id = 1, args: Record<string, unknown> = {}) {
  return {
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: { name, arguments: args },
  };
}

function sameRule(a: ToolAnswerRule, b: ToolAnswerRule): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function askOnceRulesOf(access: GrantToolAccess): ToolAnswerRule[] {
  return [
    ...(access.read === "ask_once" ? [{ group: "read" as const }] : []),
    ...(access.write === "ask_once" ? [{ group: "write" as const }] : []),
    ...Object.keys(access.overrides).flatMap((tool) =>
      access.overrides[tool] === "ask_once" ? [{ tool }] : [],
    ),
    ...Object.entries(access.operations ?? {}).flatMap(([tool, rules]) =>
      Object.entries(rules).flatMap(([operation, rule]) =>
        rule === "ask_once" ? [{ tool, operation }] : [],
      ),
    ),
  ];
}

/* UNIT_BOUNDARY_DESCRIPTION: one Agent with one grant of an MCP Connection, its rules and remembered answers held in memory as the database would: the gate decides each call with the real policy from that state, and the approvals service answers the approvals the gate files, writing remembered answers back into it. */
function world(opa: RunningOpa, access: GrantToolAccess) {
  const state: { grant: AnsweredGrant } = {
    grant: {
      connection: connectionOf("conn-a"),
      toolAccess: access,
      channels: null,
    },
  };
  const approvals = makeFakeApprovalsRepo();
  const bus = makeFakeApprovalsBus();
  const ruleReads: string[] = [];
  const gate = createExtAuthzGate({
    repo: approvals.repo,
    bus: bus.bus,
    cardReach: { reachOf: async () => "unlinked" as const },
    attendance: {
      channelTurnKinds: async () => [],
      hasAddressedTurn: async () => false,
      hasReleasedTurn: async () => false,
      hasOpenChannelTurn: async () => false,
      hasInteractiveSession: async () => true,
    },
    identityResolver: {
      resolve: async (agentId) => ({ ownerSub: "user-1", agentId }),
    },
    ruleMatcher: {
      match: async (_agentId: string, host: string) => {
        ruleReads.push(host);
        return {
          verdict: "allow" as const,
          rule: { host: "*", method: "*", pathPattern: "*" },
        };
      },
    },
    providerScopes: { covers: async () => false },
    holdSeconds: 30,
    spend: { checkCall: async () => ({ verdict: "allow" as const }) },
    questions: { ask: async () => {} },
    platformAllowedAuthorities: [],
    toolAccess: createToolAccessGate({
      connections: {
        forAgent: async () => {
          const held = [state.grant];
          return {
            limiting: (request) => toolAccessFor(held, templateOf, request),
            held: () => heldToolAccess(held, templateOf),
            granted: (connectionId) => connectionId === "conn-a",
          };
        },
      },
      decisions: opaDecisionsOf(opa, () =>
        toolAccessDataOfGrants({ "agent-1": [state.grant] }, templateOf),
      ),
      people: { of: async () => [] },
    }),
    toolCallLabels: noToolCallLabels,
  });
  const service = createApprovalsService({
    repo: {
      ...approvals.repo,
      resolvePending: async (id, verdict) => {
        const row = approvals.rows.find(
          (r) => r.id === id && r.status === "pending",
        );
        if (!row) return false;
        approvals.resolve(id, verdict as "allow_once" | "deny_once");
        return true;
      },
    },
    webSearchRuleWriter: { write: async () => {} },
    egressRuleWriter: {
      insert: async () => {
        throw new Error("a tool-call answer writes no egress rule");
      },
    },
    toolAnswerWriter: {
      remember: async (ruleIds, answer) => {
        const rules = askOnceRulesOf(state.grant.toolAccess!).filter((rule) =>
          ruleIds.includes(testRuleIdOf("agent-1", "conn-a", rule)),
        );
        const kept = (state.grant.answers ?? []).filter(
          (old) => !rules.some((rule) => sameRule(rule, old.rule)),
        );
        const written: TestToolAnswer[] = rules.map((rule) => ({
          rule,
          verdict: answer.verdict,
          answeredBy: answer.answeredBy,
        }));
        state.grant = { ...state.grant, answers: [...kept, ...written] };
        return rules.map((rule) => ({
          ruleId: testRuleIdOf("agent-1", "conn-a", rule),
          connectionId: "conn-a",
          agentId: "agent-1",
          rule,
        }));
      },
    },
    wrapperFrameSender: { send: async () => {} },
    isAgentOwnedBy: async () => true,
    ownerSub: "user-1",
    actor: "editor-1",
    actorEmail: "editor@example.com",
    agentBinding: "*",
  });
  const send = (body: GatewayBody) =>
    gate.gateRequest({
      agentId: "agent-1",
      host: HOST,
      port: 443,
      tls: true,
      method: "POST",
      path: "/mcp",
      body,
      connectionId: "conn-a",
      tlsHost: HOST,
      signal: undefined,
    });
  const filed = async (count: number) => {
    await vi.waitFor(() => expect(approvals.inserts).toBe(count));
    const row = approvals.rows[count - 1]!;
    if (row.payload.kind !== "mcp_tool_call") throw new Error("not a call");
    return { id: row.id, payload: row.payload };
  };
  const answer = async (id: string, verdict: "allow" | "deny") => {
    const outcome =
      verdict === "allow"
        ? await service.approveOnce(id)
        : await service.dismiss(id);
    expect(outcome.outcome).toBe("applied");
    bus.fire(`approval:${id}`, "");
  };
  return { state, approvals, ruleReads, send, filed, answer };
}

function messageOf(decision: unknown): string {
  if (typeof decision === "string") throw new Error(`not refused: ${decision}`);
  const { response } = decision as { response: { body: string } };
  return JSON.parse(response.body).error.message;
}

describe("Ask once at the gate", () => {
  let opa: RunningOpa;
  beforeAll(async () => {
    opa = await startOpa();
  });
  afterAll(async () => {
    await opa.stop();
  });

  const askOnce: GrantToolAccess = {
    read: "allow",
    write: "ask_once",
    overrides: {},
  };
  const otherTools = testRuleIdOf("agent-1", "conn-a", { group: "write" });

  // TEST_SCENARIO: the rule of every other tool is Ask once. The first write call is held as an approval that names the rule its answer is remembered for; an editor approves it once, which sends the call and remembers the allow with the editor as who gave it, in the security log too. The next write call, with other arguments, goes on to the egress rules with no approval.
  it("asks on the first call and follows a remembered allow", async () => {
    const log = vi.spyOn(securityLogModule, "securityLog");
    const w = world(opa, askOnce);
    const first = w.send(bodyOf(toolCall("notes_write", 1, { text: "a" })));
    const { id, payload } = await w.filed(1);
    expect(payload.askOnceRules).toEqual([otherTools]);
    await w.answer(id, "allow");
    expect(await first).toBe("allow");
    expect(w.state.grant.answers).toEqual([
      { rule: { group: "write" }, verdict: "allow", answeredBy: "editor-1" },
    ]);
    expect(log).toHaveBeenCalledWith(
      "info",
      "connection.tool_answer_remember",
      expect.objectContaining({
        actor: "editor-1",
        agentId: "agent-1",
        target: "conn-a",
        decision: "allow",
        correlationId: id,
      }),
    );

    expect(
      await w.send(bodyOf(toolCall("notes_write", 2, { text: "b" }))),
    ).toBe("allow");
    expect(w.approvals.inserts).toBe(1);
    expect(w.ruleReads).toEqual([HOST, HOST]);
    log.mockRestore();
  });

  // TEST_SCENARIO: the first call of an Ask once rule is denied. It is refused, and the next call is refused at once, with no approval, by a text that says the tool was denied before and that Ask again asks anew.
  it("refuses after a remembered deny, saying it was denied before", async () => {
    const w = world(opa, askOnce);
    const first = w.send(bodyOf(toolCall("notes_write")));
    const { id } = await w.filed(1);
    await w.answer(id, "deny");
    expect(messageOf(await first)).toContain("denied");

    const again = messageOf(await w.send(bodyOf(toolCall("notes_write", 2))));
    expect(again).toContain(
      'the tool "notes_write" is blocked for this agent on the Connection "conn-a-name": a call of it was denied before',
    );
    expect(again).toContain("Ask again");
    expect(w.approvals.inserts).toBe(1);
  });

  // TEST_SCENARIO: an Ask once rule remembers an allow, then someone chooses Ask again, which clears the answer. The next call asks again with a new approval.
  it("asks again once the answer is cleared", async () => {
    const w = world(opa, askOnce);
    w.state.grant = {
      ...w.state.grant,
      answers: [{ rule: { group: "write" }, verdict: "allow" }],
    };
    expect(await w.send(bodyOf(toolCall("notes_write")))).toBe("allow");
    expect(w.approvals.inserts).toBe(0);

    w.state.grant = { ...w.state.grant, answers: [] };
    void w.send(bodyOf(toolCall("notes_write", 2)));
    const { payload } = await w.filed(1);
    expect(payload.askOnceRules).toEqual([otherTools]);
  });

  // TEST_SCENARIO: an answer covers exactly what its rule covers: an allow remembered for one tool's own Ask once rule lets that tool through, and another tool under the Ask once rule of every other tool still asks.
  it("remembers an answer only for the rule that asked", async () => {
    const w = world(opa, {
      read: "allow",
      write: "ask_once",
      overrides: { notes_write: "ask_once" },
    });
    const first = w.send(bodyOf(toolCall("notes_write")));
    const { id, payload } = await w.filed(1);
    expect(payload.askOnceRules).toEqual([
      testRuleIdOf("agent-1", "conn-a", { tool: "notes_write" }),
    ]);
    await w.answer(id, "allow");
    expect(await first).toBe("allow");
    expect(await w.send(bodyOf(toolCall("notes_write", 2)))).toBe("allow");

    void w.send(bodyOf(toolCall("notes_delete", 3)));
    const second = await w.filed(2);
    expect(second.payload.askOnceRules).toEqual([otherTools]);
  });

  // TEST_SCENARIO: two identical calls of an Ask once rule wait on one approval. Its one approve once releases both, since the remembered allow lets each through, and no second approval is filed.
  it("releases every identical call waiting on the ask with its one answer", async () => {
    const w = world(opa, askOnce);
    const one = w.send(bodyOf(toolCall("notes_write", 1, { text: "same" })));
    const { id } = await w.filed(1);
    const two = w.send(bodyOf(toolCall("notes_write", 2, { text: "same" })));
    await vi.waitFor(() => expect(w.approvals.rows[0]!.status).toBe("pending"));
    await new Promise((resolve) => setTimeout(resolve, 50));
    await w.answer(id, "allow");
    expect(await Promise.all([one, two])).toEqual(["allow", "allow"]);
    expect(w.approvals.inserts).toBe(1);
  });

  // TEST_SCENARIO: issue_write's close operation is Ask once and its label operation blocked, while every other tool is allowed. The first close asks, naming the close rule alone to remember; once allowed, the next close goes through with no approval, a relabel is still refused by its own rule, and an edit, which has no rule of its own, follows the tool.
  it("asks once for one operation and leaves the others to their own rules", async () => {
    const w = world(opa, {
      read: "allow",
      write: "allow",
      overrides: {},
      operations: { issue_write: { close: "ask_once", label: "block" } },
    });
    const close = (id: number) =>
      bodyOf(
        toolCall("issue_write", id, {
          method: "update",
          issue_number: id,
          state: "closed",
        }),
      );
    const first = w.send(close(1));
    const { id, payload } = await w.filed(1);
    expect(payload.operation).toBe("close");
    expect(payload.askOnceRules).toEqual([
      testRuleIdOf("agent-1", "conn-a", {
        tool: "issue_write",
        operation: "close",
      }),
    ]);
    await w.answer(id, "allow");
    expect(await first).toBe("allow");
    expect(w.state.grant.answers).toEqual([
      {
        rule: { tool: "issue_write", operation: "close" },
        verdict: "allow",
        answeredBy: "editor-1",
      },
    ]);

    expect(await w.send(close(2))).toBe("allow");
    const label = messageOf(
      await w.send(
        bodyOf(
          toolCall("issue_write", 3, {
            method: "update",
            issue_number: 3,
            labels: ["bug"],
          }),
        ),
      ),
    );
    expect(label).toContain(
      'the label operation of the tool "issue_write" is blocked for this agent on the Connection "conn-a-name", so the call was not made.',
    );
    expect(
      await w.send(
        bodyOf(
          toolCall("issue_write", 4, {
            method: "update",
            issue_number: 4,
            title: "t",
          }),
        ),
      ),
    ).toBe("allow");
    expect(w.approvals.inserts).toBe(1);
  });

  // TEST_SCENARIO: issue_write's close operation is Ask once and its first close is denied. The held call's refusal names the close operation, and the next close is refused at once by a text that names the operation and says a close was denied before; an edit, which has no rule of its own, still follows the tool.
  it("names the operation when a remembered deny refuses it", async () => {
    const w = world(opa, {
      read: "allow",
      write: "allow",
      overrides: {},
      operations: { issue_write: { close: "ask_once" } },
    });
    const close = (id: number) =>
      bodyOf(
        toolCall("issue_write", id, {
          method: "update",
          issue_number: id,
          state: "closed",
        }),
      );
    const first = w.send(close(1));
    const { id } = await w.filed(1);
    await w.answer(id, "deny");
    expect(messageOf(await first)).toContain(
      'the owner denied this call of "issue_write" (the close operation)',
    );

    const again = messageOf(await w.send(close(2)));
    expect(again).toContain(
      'the close operation of the tool "issue_write" is blocked for this agent on the Connection "conn-a-name": a close of "issue_write" was denied before, at ',
    );
    expect(again).toContain("until someone chooses Ask again");
    expect(again).not.toMatch(/OPA|Rego|sidecar/);
    expect(w.approvals.inserts).toBe(1);
  });

  // TEST_SCENARIO: the rule of every other tool is Ask always. Its approval names no rule to remember, approve once sends only that call, nothing is remembered, and the next call asks again.
  it("asks on every call under Ask always", async () => {
    const w = world(opa, { read: "allow", write: "ask", overrides: {} });
    const first = w.send(bodyOf(toolCall("notes_write")));
    const { id, payload } = await w.filed(1);
    expect(payload.askOnceRules).toBeUndefined();
    await w.answer(id, "allow");
    expect(await first).toBe("allow");
    expect(w.state.grant.answers).toBeUndefined();

    void w.send(bodyOf(toolCall("notes_write", 2)));
    await w.filed(2);
  });
});
