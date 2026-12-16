// TEST_OVERVIEW: the order of an answer to a held Ask once call, with the real policy sync and a real OPA. The answer is remembered as the rule's answer, which makes the sidecar's data old until the next push lands, and a call decided from old data is not decided at all. So the held call is woken only after the answer was stored and its push was tried: a call woken earlier would be checked again in that moment and refused, while its card says it was allowed. A store that fails still wakes the call, and a push that fails leaves the call a refusal that asks for a retry, with the approval kept.
import type { Subscription } from "rxjs";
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
import {
  events$,
  EventType,
  ofType,
  type ApprovalResolved,
} from "../../events.js";
import { createApprovalsService } from "../../modules/approvals/services/approvals-service.js";
import { createExtAuthzGate } from "../../modules/approvals/services/ext-authz-gate.js";
import { approvalChannelOf } from "../../modules/approvals/services/held-verdict.js";
import { createToolAccessGate } from "../../modules/approvals/services/tool-access-gate.js";
import type { GatewayBody } from "../../modules/approvals/domain/check-body.js";
import { toolAnswerWriterOf } from "../../modules/connections/compose.js";
import {
  heldToolAccess,
  toolAccessFor,
} from "../../modules/connections/domain/tool-access.js";
import { createOpaClient } from "../../modules/tool-policy/infrastructure/opa-client.js";
import {
  createOpaToolDecisions,
  TOOL_ACCESS_DATA_PATH,
} from "../../modules/tool-policy/infrastructure/opa-tool-decisions.js";
import { createToolPolicySync } from "../../modules/tool-policy/services/tool-policy-sync.js";
import {
  makeFakeApprovalsBus,
  makeFakeApprovalsRepo,
  noToolCallLabels,
} from "../helpers/approvals-fakes.js";
import {
  startOpa,
  testRuleIdOf,
  toolAccessDataOfGrants,
  type AnsweredGrant,
  type RunningOpa,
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

const ASK_ONCE: GrantToolAccess = {
  read: "allow",
  write: "ask_once",
  overrides: {},
};
const WRITE_RULE = testRuleIdOf("agent-1", "conn-a", { group: "write" });

function writeCall(id: number): GatewayBody {
  return {
    sent: true,
    partial: false,
    bytes: new TextEncoder().encode(
      JSON.stringify({
        jsonrpc: "2.0",
        id,
        method: "tools/call",
        params: { name: "notes_write", arguments: { text: "a" } },
      }),
    ),
  };
}

function messageOf(decision: unknown): string {
  if (typeof decision === "string") throw new Error(`not refused: ${decision}`);
  const { response } = decision as { response: { body: string } };
  return JSON.parse(response.body).error.message;
}

const soon = (ms: number) =>
  new Promise<"still waiting">((resolve) =>
    setTimeout(() => resolve("still waiting"), ms),
  );

/* One Agent with one grant whose write tools are Ask once, wired as the api-server wires it: the gate decides with the real policy in a real OPA, the data reaches OPA only through the real sync, an answer is remembered through the real writer, which tells that sync, and a resolved approval wakes its held call from the event the service emits. `push` is the test's hand on the sidecar's write: it can hold one open or fail one. `beforeGrantRead` holds back the gate's next read of the grants, which after the approval is filed is the check of the woken call. */
function world(opa: RunningOpa) {
  const state: {
    grant: AnsweredGrant;
    storeFails: boolean;
    beforeGrantRead: Promise<void> | null;
  } = {
    grant: { connection, toolAccess: ASK_ONCE, channels: null },
    storeFails: false,
    beforeGrantRead: null,
  };
  const client = createOpaClient({ url: opa.url });
  const push = {
    hold: null as Promise<void> | null,
    failNext: false,
    onPut: null as (() => void) | null,
    puts: 0,
    landed: 0,
  };
  const sync = createToolPolicySync({
    data: {
      read: async () =>
        toolAccessDataOfGrants({ "agent-1": [state.grant] }, templateOf),
    },
    store: {
      put: async (document) => {
        push.puts += 1;
        push.onPut?.();
        if (push.failNext) {
          push.failNext = false;
          throw new Error("the sidecar did not answer");
        }
        await push.hold;
        await client.putData(TOOL_ACCESS_DATA_PATH, document);
        push.landed += 1;
      },
    },
    log: () => {},
    everyMs: 3_600_000,
    retryMs: 20,
  });
  const approvals = makeFakeApprovalsRepo();
  const bus = makeFakeApprovalsBus();
  const wake: Subscription = events$()
    .pipe(ofType<ApprovalResolved>(EventType.ApprovalResolved))
    .subscribe((event) => bus.fire(approvalChannelOf(event.approvalId), ""));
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
        forAgent: async () => {
          await state.beforeGrantRead;
          const held = [state.grant];
          return {
            limiting: (request) => toolAccessFor(held, templateOf, request),
            held: () => heldToolAccess(held, templateOf),
            granted: (connectionId) => connectionId === "conn-a",
          };
        },
      },
      decisions: createOpaToolDecisions({
        opa: client,
        requiredVersion: sync.required,
        refill: sync.refill,
      }),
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
    toolAnswerWriter: toolAnswerWriterOf(
      {
        rememberToolAnswers: async (ruleIds, answer) => {
          if (state.storeFails) throw new Error("the database is away");
          if (!ruleIds.includes(WRITE_RULE)) return [];
          state.grant = {
            ...state.grant,
            answers: [{ rule: { group: "write" }, ...answer }],
          };
          return [
            {
              ruleId: WRITE_RULE,
              connectionId: "conn-a",
              agentId: "agent-1",
              rule: { group: "write" },
              ...answer,
              answeredAt: new Date(),
            },
          ];
        },
      },
      () => sync.changed(),
    ),
    wrapperFrameSender: { send: async () => {} },
    isAgentOwnedBy: async () => true,
    ownerSub: "user-1",
    actor: "editor-1",
    actorEmail: "editor@example.com",
    agentBinding: "*",
  });
  const send = (id: number) =>
    gate.gateRequest({
      agentId: "agent-1",
      host: HOST,
      port: 443,
      tls: true,
      method: "POST",
      path: "/mcp",
      body: writeCall(id),
      connectionId: "conn-a",
      tlsHost: HOST,
      signal: undefined,
    });
  const filed = async () => {
    await vi.waitFor(() => expect(approvals.inserts).toBe(1));
    return approvals.rows[0]!.id;
  };
  return {
    state,
    approvals,
    push,
    sync,
    service,
    send,
    filed,
    stop: () => {
      wake.unsubscribe();
      sync.stop();
    },
  };
}

describe("the answer to a held Ask once call", () => {
  let opa: RunningOpa;
  let w: ReturnType<typeof world>;
  beforeAll(async () => {
    opa = await startOpa();
  });
  afterAll(async () => {
    await opa.stop();
  });
  afterEach(() => {
    w.stop();
  });

  // TEST_SCENARIO: an editor allows a held write call, and the sidecar is slow to take the answer's push. While that push is open the call still waits: it is not woken into a check the old data cannot decide. Once the push lands the call goes, and the next call follows the remembered answer without asking. A check of the woken call is held back until the push has begun, so a call woken before the answer was stored meets the old data, as it does when the store is quicker than the wake.
  it("wakes the call only after the answer's push, so an allowed call is sent", async () => {
    w = world(opa);
    await w.sync.start();
    const first = w.send(1);
    const id = await w.filed();
    let release!: () => void;
    w.push.hold = new Promise<void>((resolve) => (release = resolve));
    const pushBegun = new Promise<void>((resolve) => (w.push.onPut = resolve));
    w.state.beforeGrantRead = pushBegun;
    const answered = w.service.approveOnce(id);
    await pushBegun;
    expect(await Promise.race([first, soon(500)])).toBe("still waiting");
    release();
    expect(await first).toBe("allow");
    expect((await answered).outcome).toBe("applied");
    expect(w.state.grant.answers).toEqual([
      { rule: { group: "write" }, verdict: "allow", answeredBy: "editor-1" },
    ]);
    expect(await w.send(2)).toBe("allow");
    expect(w.approvals.inserts).toBe(1);
  });

  // TEST_SCENARIO: the answer cannot be stored. The approval is answered all the same, so the held call is woken and sent on its approval; nothing is remembered, and the next call asks again.
  it("still wakes the call when the answer cannot be stored", async () => {
    w = world(opa);
    await w.sync.start();
    const first = w.send(1);
    const id = await w.filed();
    w.state.storeFails = true;
    expect((await w.service.approveOnce(id)).outcome).toBe("applied");
    expect(await first).toBe("allow");
    expect(w.state.grant.answers).toBeUndefined();
  });

  // TEST_SCENARIO: the answer is stored and its push fails. The woken call cannot be decided from the old data, so it is refused with the text that asks for a retry, never with one that says the Agent holds no grant. The sync pushes again by itself, and the retry follows the remembered answer without a second approval.
  it("asks for a retry when the answer's push fails, and the retry is sent", async () => {
    w = world(opa);
    await w.sync.start();
    const first = w.send(1);
    const id = await w.filed();
    const landedBefore = w.push.landed;
    w.push.failNext = true;
    expect((await w.service.approveOnce(id)).outcome).toBe("applied");
    const refused = messageOf(await first);
    expect(refused).toContain("could not decide");
    expect(refused).not.toContain("does not hold a grant of");
    await vi.waitFor(() => expect(w.push.landed).toBeGreaterThan(landedBefore));
    expect(await w.send(2)).toBe("allow");
    expect(w.approvals.inserts).toBe(1);
  });
});
