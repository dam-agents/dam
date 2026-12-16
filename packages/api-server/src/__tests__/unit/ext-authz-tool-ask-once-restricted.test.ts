// TEST_OVERVIEW: Ask once on a Restricted Agent, at the ext_authz gate with the chart's policy in a real OPA. Nobody may leave a Restricted Agent an allowance that is remembered, so an Ask once rule there asks on every call, as Ask always does: the hold names no Ask once rule, so no answer is stored, an allow answers the one call, and the card outside the web UI offers "Allow once" and does not say the answer is remembered. A remembered allow that the rule already has is not followed. A remembered deny opens nothing and still refuses. An Agent whose mark cannot be read is held as a restricted one. The same rule on an ordinary Agent remembers its answer, as before.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Connection, GrantToolAccess } from "api-server-api";
import { createApprovalsService } from "../../modules/approvals/services/approvals-service.js";
import { createExtAuthzGate } from "../../modules/approvals/services/ext-authz-gate.js";
import { createOwnerRequestPorts } from "../../modules/approvals/services/owner-request-ports.js";
import { createToolAccessGate } from "../../modules/approvals/services/tool-access-gate.js";
import { callRow } from "../../modules/channels/domain/owner-request-cards.js";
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

const connection = {
  id: "conn-a",
  ownerId: "user-1",
  templateId: "notes",
  name: "conn-a-name",
  inputs: {},
  auth: {
    kind: "oauth",
    clientId: "cid",
    scopes: [],
    accessTokenRef: { storeId: "test", path: "conn-a", field: "access_token" },
  },
  contributions: [
    {
      kind: "egress-inject",
      host: HOST,
      headerName: "Authorization",
      valueFormat: "Bearer {value}",
    },
    { kind: "mcp-entry", name: "conn-a", url: `https://${HOST}/mcp` },
  ],
} as unknown as Connection;

const askOnce: GrantToolAccess = {
  read: "allow",
  write: "ask_once",
  overrides: {},
};

/* UNIT_BOUNDARY_DESCRIPTION: one Agent with one grant whose rule of every other tool is Ask once, the grant's remembered answers held in memory as the database would: the gate decides each write call with the real policy, the approvals service answers the approvals the gate files, and `stored` lists every answer it wrote. `restricted` answers whether the Agent is a Restricted Agent, as the gate asks it. */
function world(
  opa: RunningOpa,
  restricted: () => Promise<boolean>,
  answers: readonly TestToolAnswer[] = [],
) {
  const grant: AnsweredGrant = {
    connection,
    toolAccess: askOnce,
    channels: null,
    answers,
  };
  const approvals = makeFakeApprovalsRepo();
  const bus = makeFakeApprovalsBus();
  const stored: string[] = [];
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
      match: async () => ({
        verdict: "allow" as const,
        rule: { host: "*", method: "*", pathPattern: "*" },
      }),
    },
    providerScopes: { covers: async () => false },
    holdSeconds: 30,
    spend: { checkCall: async () => ({ verdict: "allow" as const }) },
    questions: { ask: async () => {} },
    platformAllowedAuthorities: [],
    toolAccess: createToolAccessGate({
      connections: {
        forAgent: async () => ({
          limiting: (request) => toolAccessFor([grant], templateOf, request),
          held: () => heldToolAccess([grant], templateOf),
          granted: (connectionId) => connectionId === "conn-a",
        }),
      },
      isRestricted: restricted,
      decisions: opaDecisionsOf(opa, () =>
        toolAccessDataOfGrants({ "agent-1": [grant] }, templateOf),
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
        stored.push(`${answer.verdict} ${ruleIds.join(",")}`);
        return [];
      },
    },
    wrapperFrameSender: { send: async () => {} },
    isAgentOwnedBy: async () => true,
    ownerSub: "user-1",
    actor: "user-1",
    actorEmail: "owner@example.com",
    agentBinding: "*",
  });
  const write = (id: number) =>
    gate.gateRequest({
      agentId: "agent-1",
      host: HOST,
      port: 443,
      tls: true,
      method: "POST",
      path: "/mcp",
      body: {
        sent: true,
        partial: false,
        bytes: new TextEncoder().encode(
          JSON.stringify({
            jsonrpc: "2.0",
            id,
            method: "tools/call",
            params: { name: "notes_write", arguments: { text: `note ${id}` } },
          }),
        ),
      },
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
  /* UNIT_BOUNDARY_DESCRIPTION: the Slack row of one filed approval, built from its stored row as the channel builds it: the labels of its buttons and every line of text it shows. */
  const slackRow = async (id: string) => {
    const view = await createOwnerRequestPorts({
      repo: approvals.repo,
      waiters: { count: () => 0 } as never,
      releaseTurnWaits: async () => 0 as never,
      promotionRulesOf: async () => [],
    }).view(id);
    const blocks = callRow(
      {
        view: { ...view!, agentName: "Notes agent" } as never,
        nobodyWaits: true,
        dismissed: false,
        answeredHere: false,
        deciderName: null,
      },
      "https://dam.example.com",
    );
    const actions = blocks.find((block) => block.type === "actions") as
      { elements: { text?: { text: string } }[] } | undefined;
    return {
      buttons: (actions?.elements ?? []).map((el) => el.text?.text ?? ""),
      text: JSON.stringify(blocks),
    };
  };
  return { approvals, stored, write, filed, answer, slackRow };
}

function messageOf(decision: unknown): string {
  if (typeof decision === "string") throw new Error(`not refused: ${decision}`);
  const { response } = decision as { response: { body: string } };
  return JSON.parse(response.body).error.message;
}

describe("Ask once on a Restricted Agent", () => {
  let opa: RunningOpa;
  beforeAll(async () => {
    opa = await startOpa();
  });
  afterAll(async () => {
    await opa.stop();
  });
  const restricted = async () => true;
  const ordinary = async () => false;

  // TEST_SCENARIO: the first write call is held and its approval names no Ask once rule. The owner allows it: the call goes, and no answer is stored. The next write call is held again as a second approval, which the owner denies: that call is refused, and still no answer is stored.
  it("asks on every call and stores no answer", async () => {
    const w = world(opa, restricted);
    const first = w.write(1);
    const one = await w.filed(1);
    expect(one.payload.askOnceRules).toBeUndefined();
    await w.answer(one.id, "allow");
    expect(await first).toBe("allow");

    const second = w.write(2);
    const two = await w.filed(2);
    expect(two.payload.askOnceRules).toBeUndefined();
    await w.answer(two.id, "deny");
    expect(messageOf(await second)).toContain("denied");

    void w.write(3);
    await w.filed(3);
    expect(w.stored).toEqual([]);
  });

  // TEST_SCENARIO: the rule already has a remembered allow, as one stored before could. The call does not follow it: it is held, and its approval names no rule.
  it("does not follow a remembered allow the rule already has", async () => {
    const w = world(opa, restricted, [
      { rule: { group: "write" }, verdict: "allow" },
    ]);
    void w.write(1);
    const { payload } = await w.filed(1);
    expect(payload.askOnceRules).toBeUndefined();
  });

  // TEST_SCENARIO: the rule already has a remembered deny. A deny opens nothing, so the call is refused at once with the text that says it was denied before, and no approval is filed.
  it("still refuses after a remembered deny", async () => {
    const w = world(opa, restricted, [
      { rule: { group: "write" }, verdict: "deny" },
    ]);
    expect(messageOf(await w.write(1))).toContain("was denied before");
    expect(w.approvals.inserts).toBe(0);
  });

  // TEST_SCENARIO: the card of the held call outside the web UI is built from the stored approval. On a Restricted Agent it offers "Allow once" and "Deny" and does not say the answer is remembered; on an ordinary Agent the same call offers "Allow" and says so.
  it("offers Allow once on its Slack card, not the remembered Allow", async () => {
    const r = world(opa, restricted);
    void r.write(1);
    const held = await r.slackRow((await r.filed(1)).id);
    expect(held.buttons.slice(0, 2)).toEqual(["Allow once", "Deny"]);
    expect(held.text).not.toContain("remembered");

    const o = world(opa, ordinary);
    void o.write(1);
    const remembered = await o.slackRow((await o.filed(1)).id);
    expect(remembered.buttons.slice(0, 2)).toEqual(["Allow", "Deny"]);
    expect(remembered.text).toContain("your answer is remembered");
  });

  // TEST_SCENARIO: the Agent's mark cannot be read. The gate holds the Agent as a restricted one: a remembered allow is not followed and the approval names no rule.
  it("holds an Agent whose mark cannot be read as a restricted one", async () => {
    const w = world(opa, async () => {
      throw new Error("the agent store is down");
    }, [{ rule: { group: "write" }, verdict: "allow" }]);
    void w.write(1);
    const { payload } = await w.filed(1);
    expect(payload.askOnceRules).toBeUndefined();
  });

  // TEST_SCENARIO: the same rule on an ordinary Agent: the approval names the rule, the owner's allow is stored, and a remembered allow is followed without an approval.
  it("leaves an ordinary Agent's Ask once as it was", async () => {
    const w = world(opa, ordinary);
    const first = w.write(1);
    const { id, payload } = await w.filed(1);
    expect(payload.askOnceRules).toHaveLength(1);
    await w.answer(id, "allow");
    expect(await first).toBe("allow");
    expect(w.stored).toEqual([`allow ${payload.askOnceRules![0]}`]);

    const answered = world(opa, ordinary, [
      { rule: { group: "write" }, verdict: "allow" },
    ]);
    expect(await answered.write(1)).toBe("allow");
    expect(answered.approvals.inserts).toBe(0);
  });
});
