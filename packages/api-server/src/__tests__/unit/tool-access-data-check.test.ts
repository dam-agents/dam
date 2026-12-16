// TEST_OVERVIEW: Sentry's data check at the ext_authz gate. For an Agent with Sentry on, once the chart's policy in a real OPA allows a tool call, or before it asks for an approval, the gate sends the call to the data check over HTTP: the Agent, the Connection, the host, the tool, its operations, the people the Agent acts for and the call's arguments, with the install's token. A deny refuses the call, quoting the company security policy's sentence and what data the call carries, and never names how the decision is made. An allow lets the call go on to the egress rules. A check that cannot be reached, gives no verdict within the timeout or answers something that is not a verdict refuses the call with a retry. An Agent with Sentry off is not checked, a call the policy refuses never reaches the check, and a call that asks is checked before anyone is asked, so an approval never releases data the check refuses.
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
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
import { createExtAuthzGate } from "../../modules/approvals/services/ext-authz-gate.js";
import { createApprovalsService } from "../../modules/approvals/services/approvals-service.js";
import {
  createToolAccessGate,
  type ToolAccessPerson,
} from "../../modules/approvals/services/tool-access-gate.js";
import type { GatewayBody } from "../../modules/approvals/domain/check-body.js";
import { createSentryAgents } from "../../modules/agents/services/sentry-agents.js";
import {
  heldToolAccess,
  toolAccessFor,
} from "../../modules/connections/domain/tool-access.js";
import type { ToolAccessData } from "../../modules/connections/domain/tool-access-data.js";
import {
  createSentryDataCheck,
  sentryAgentOf,
} from "../../modules/tool-policy/infrastructure/sentry-data-check.js";
import {
  makeFakeApprovalsBus,
  makeFakeApprovalsRepo,
  noToolCallLabels,
} from "../helpers/approvals-fakes.js";
import {
  companyDataOf,
  opaDecisionsOf,
  startOpa,
  toolAccessDataOfGrants,
  type AnsweredGrant,
  type RunningOpa,
} from "../helpers/opa.js";

const HOST = "api.githubcopilot.com";
const OTHER = "mcp.other.example.com";
const TOKEN = "data-check-token-0123456789";
const SENTENCE = "Personal data may not leave the company.";
const MECHANISM = /OPA|Rego|sidecar|aiac|\bdg\b|Sentry|span|bridge/i;

const templateOf = (templateId: string) => ({
  toolAccess: { readTools: ["issue_read"] },
  defaultToolMode: "read-only" as const,
  authKind: "oauth" as const,
  contributions: [
    {
      kind: "mcp-entry" as const,
      name: templateId,
      url: `https://${templateId === "other" ? OTHER : HOST}/mcp`,
    },
  ],
});

function connectionOf(id: string, name: string, host: string): Connection {
  return {
    id,
    ownerId: "user-1",
    templateId: host === HOST ? "github" : "other",
    name,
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
        host,
        headerName: "Authorization",
        valueFormat: "Bearer {value}",
      },
      { kind: "mcp-entry", name, url: `https://${host}/mcp` },
    ],
  } as unknown as Connection;
}

const CONNECTION = connectionOf("conn-a", "github", HOST);
const SECOND = connectionOf("conn-b", "other", OTHER);

const ALICE: ToolAccessPerson = { username: "alice", roles: ["developer"] };

interface Asked {
  readonly authorization: string | undefined;
  readonly path: string | undefined;
  readonly body: Record<string, unknown>;
}

type Answer =
  | { readonly status: number; readonly body: unknown }
  | { readonly silent: true }
  | { readonly redirect: string };

/* UNIT_BOUNDARY_DESCRIPTION: the data check faked at its HTTP boundary: a loopback server that records every question and answers with what the test sets, or never answers. */
async function startFakeCheck() {
  const asked: Asked[] = [];
  let answer: Answer | ((body: Record<string, unknown>) => Answer) = {
    status: 200,
    body: { verdict: "allow" },
  };
  const read = async (request: IncomingMessage) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<
      string,
      unknown
    >;
  };
  const server: Server = createServer((request, response) => {
    void read(request).then((body) => {
      asked.push({
        authorization: request.headers.authorization,
        path: request.url,
        body,
      });
      const now = typeof answer === "function" ? answer(body) : answer;
      if ("silent" in now) return;
      if ("redirect" in now) {
        response.writeHead(307, { location: now.redirect });
        response.end();
        return;
      }
      response.writeHead(now.status, {
        "content-type": "application/json",
      });
      response.end(
        typeof now.body === "string" ? now.body : JSON.stringify(now.body),
      );
    });
  });
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    asked,
    answer(next: Answer | ((body: Record<string, unknown>) => Answer)) {
      answer = next;
    },
    async stop() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

type FakeCheck = Awaited<ReturnType<typeof startFakeCheck>>;

function world(
  opa: RunningOpa,
  opts: {
    checkUrl: string;
    access?: GrantToolAccess;
    sentry?: boolean;
    launcher?: boolean;
    second?: GrantToolAccess;
    token?: string | null;
    agentReadFails?: boolean;
    switchOffAfterFirstRead?: boolean;
    timeoutMs?: number;
  },
) {
  const own = opts.sentry ?? true;
  const launcher = opts.launcher ?? false;
  const sentry = own || launcher;
  const held: AnsweredGrant[] = [
    {
      connection: CONNECTION,
      toolAccess: opts.access ?? {
        read: "allow",
        write: "allow",
        overrides: {},
      },
      channels: null,
    },
    ...(opts.second
      ? [{ connection: SECOND, toolAccess: opts.second, channels: null }]
      : []),
  ];
  const agents = [
    {
      id: "agent-1",
      name: "agent-1",
      spec: { name: "Issue workbench", sentry: own },
    },
    { id: "agent-0", name: "agent-0", spec: { sentry: launcher } },
  ];
  let reads = 0;
  const sentryAgents = createSentryAgents({
    enabled: true,
    agents: {
      get: async (id) => {
        const agent = agents.find((a) => a.id === id) ?? null;
        if (id !== "agent-1" || !agent || !opts.switchOffAfterFirstRead)
          return agent;
        reads += 1;
        return reads === 1 ? agent : { ...agent, spec: { sentry: false } };
      },
      list: async () => agents,
    },
    parents: {
      parentsOf: async (ids) =>
        new Map(ids.includes("agent-1") ? [["agent-1", "agent-0"]] : []),
    },
  });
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
        forAgent: async (agentId) => {
          const on = await sentryAgents.has(agentId);
          return {
            limiting: (request) =>
              toolAccessFor(held, templateOf, request, { everyGrant: on }),
            held: () => heldToolAccess(held, templateOf, { everyGrant: on }),
            granted: (connectionId) =>
              held.some((grant) => grant.connection.id === connectionId),
            sentry: on,
          };
        },
      },
      decisions: opaDecisionsOf(
        opa,
        () =>
          ({
            ...toolAccessDataOfGrants({ "agent-1": held }, templateOf),
            ...companyDataOf({
              rules: [],
              sentryAgents: sentry ? ["agent-1"] : [],
            }),
          }) as ToolAccessData,
      ),
      people: { of: async () => [ALICE] },
      dataCheck: {
        sentryAgent: sentryAgentOf({
          agent: async (id) => {
            if (opts.agentReadFails) throw new Error("the database is gone");
            return agents.find((agent) => agent.id === id) ?? null;
          },
        }),
        ...createSentryDataCheck({
          url: opts.checkUrl,
          token: opts.token === null ? undefined : (opts.token ?? TOKEN),
          timeoutMs: opts.timeoutMs ?? 2_000,
        }),
      },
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
    toolAnswerWriter: { remember: async () => [] },
    wrapperFrameSender: { send: async () => {} },
    isAgentOwnedBy: async () => true,
    ownerSub: "user-1",
    actor: "user-1",
    actorEmail: "owner@example.com",
    agentBinding: "*",
  });
  const send = (
    name: string,
    args: Record<string, unknown>,
    hostHeader = HOST,
  ) =>
    gate.gateRequest({
      agentId: "agent-1",
      host: hostHeader,
      port: 443,
      tls: true,
      method: "POST",
      path: "/mcp",
      body: bodyOf({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
      connectionId: "conn-a",
      tlsHost: HOST,
      signal: undefined,
    });
  const sendBatch = (calls: readonly Record<string, unknown>[]) =>
    gate.gateRequest({
      agentId: "agent-1",
      host: HOST,
      port: 443,
      tls: true,
      method: "POST",
      path: "/mcp",
      body: bodyOf(
        calls.map((args, i) => ({
          jsonrpc: "2.0",
          id: i + 1,
          method: "tools/call",
          params: { name: "add_issue_comment", arguments: args },
        })),
      ),
      connectionId: "conn-a",
      tlsHost: HOST,
      signal: undefined,
    });
  const approve = async () => {
    await vi.waitFor(() => expect(approvals.inserts).toBe(1));
    const row = approvals.rows[0]!;
    expect((await service.approveOnce(row.id)).outcome).toBe("applied");
    bus.fire(`approval:${row.id}`, "");
  };
  return { approvals, ruleReads, send, sendBatch, approve };
}

function bodyOf(value: unknown): GatewayBody {
  return {
    sent: true,
    partial: false,
    bytes: new TextEncoder().encode(JSON.stringify(value)),
  };
}

function messageOf(decision: unknown): string {
  if (typeof decision === "string") throw new Error(`not refused: ${decision}`);
  const { response } = decision as { response: { body: string } };
  return JSON.parse(response.body).error.message;
}

const COMMENT = {
  owner: "s-and-p-team",
  repo: "demo",
  issue_number: 7,
  body: "Reach Alice at alice.mayer@example.com or +1 555 0100.",
};
const CLOSE = { method: "update", issue_number: 7, state: "closed" };

describe("Sentry's data check at the gate", () => {
  let opa: RunningOpa;
  let check: FakeCheck;
  beforeAll(async () => {
    opa = await startOpa();
    check = await startFakeCheck();
  });
  afterAll(async () => {
    await check.stop();
    await opa.stop();
  });
  afterEach(() => {
    check.asked.length = 0;
    check.answer({ status: 200, body: { verdict: "allow" } });
  });

  // TEST_SCENARIO: the company security policy says personal data may not leave, and Alice's Agent posts a comment that carries an email address. The check is asked with the Agent, the Connection, the host, the tool, its operations, the people and the arguments, with the token; its deny refuses the call, quoting the policy's sentence and what the call carries, and the text names no mechanism. Nothing reaches the egress rules.
  it("refuses a call that carries data the company policy refuses, quoting its sentence", async () => {
    check.answer({
      status: 200,
      body: {
        verdict: "deny",
        policy: [SENTENCE],
        carries: "personal contact details",
      },
    });
    const w = world(opa, { checkUrl: check.url });
    const text = messageOf(await w.send("add_issue_comment", COMMENT));
    expect(text).toContain(
      `this call of the tool "add_issue_comment" on the Connection "github" was not made, because the company security policy says: "${SENTENCE}" and this call carries personal contact details.`,
    );
    expect(text).toContain("only an Operator can change it");
    expect(text).not.toMatch(MECHANISM);
    expect(w.ruleReads).toEqual([]);
    expect(check.asked).toEqual([
      {
        authorization: `Bearer ${TOKEN}`,
        path: "/v1/data-check",
        body: {
          agent: { id: "agent-1", name: "Issue workbench" },
          connection: { id: "conn-a", name: "github" },
          host: HOST,
          tool: "add_issue_comment",
          operations: [],
          people: [{ username: "alice", roles: ["developer"] }],
          arguments: COMMENT,
        },
      },
    ]);
  });

  // TEST_SCENARIO: a deny of one operation of a tool names that operation, as every other refusal does.
  it("names the operation of a tool it refuses", async () => {
    check.answer({
      status: 200,
      body: { verdict: "deny", policy: [SENTENCE], carries: "an address" },
    });
    const w = world(opa, { checkUrl: check.url });
    const text = messageOf(await w.send("issue_write", CLOSE));
    expect(text).toContain(
      'this call of the close operation of the tool "issue_write"',
    );
    expect(check.asked[0]?.body.operations).toEqual(["close"]);
  });

  // TEST_SCENARIO: the check allows the call, as it does when the company policy has no data rule: the call goes on to the egress rules and is sent.
  it("lets an allowed call go on to the egress rules", async () => {
    const w = world(opa, { checkUrl: check.url });
    expect(await w.send("add_issue_comment", COMMENT)).toBe("allow");
    expect(w.ruleReads).toEqual([HOST]);
    expect(check.asked).toHaveLength(1);
  });

  // TEST_SCENARIO: the check cannot be reached. The call is refused with a retry, and the text blames nobody and names no mechanism.
  it("refuses a call when the check cannot be reached", async () => {
    const gone = await startFakeCheck();
    await gone.stop();
    const w = world(opa, { checkUrl: gone.url });
    const text = messageOf(await w.send("add_issue_comment", COMMENT));
    expect(text).toContain(
      'the data this call carries on the Connection "github" could not be checked against the company security policy just now, so the call was not made. Retry in a few seconds.',
    );
    expect(text).not.toMatch(MECHANISM);
    expect(w.ruleReads).toEqual([]);
  });

  // TEST_SCENARIO: the check gives no answer within the timeout, or answers that it has no verdict in time. Either refuses the call with a retry.
  it("refuses a call when no verdict comes in time", async () => {
    check.answer({ silent: true });
    const w = world(opa, { checkUrl: check.url, timeoutMs: 200 });
    expect(messageOf(await w.send("add_issue_comment", COMMENT))).toContain(
      "Retry in a few seconds.",
    );
    check.answer({ status: 200, body: { verdict: "undecided" } });
    expect(messageOf(await w.send("add_issue_comment", COMMENT))).toContain(
      "Retry in a few seconds.",
    );
    expect(check.asked).toHaveLength(2);
    expect(w.ruleReads).toEqual([]);
  });

  // TEST_SCENARIO: the check answers with an error status, or with something that is not a verdict. Each refuses the call: only an allow lets it through.
  it("refuses a call when the answer is not a verdict", async () => {
    const w = world(opa, { checkUrl: check.url });
    for (const answer of [
      { status: 401, body: { error: "unauthorized" } },
      { status: 200, body: "not json" },
      { status: 200, body: { verdict: "maybe" } },
      { status: 200, body: { verdict: "deny" } },
      { status: 500, body: { verdict: "allow" } },
    ]) {
      check.answer(answer);
      expect(messageOf(await w.send("add_issue_comment", COMMENT))).toContain(
        "could not be checked against the company security policy",
      );
    }
    expect(check.asked).toHaveLength(5);
    expect(w.ruleReads).toEqual([]);
  });

  // TEST_SCENARIO: an Agent with Sentry off, whose grant limits its tool calls, is never sent to the check, even when the check would refuse: its call goes on as the tool rules decide.
  it("skips the check for an Agent with Sentry off", async () => {
    check.answer({
      status: 200,
      body: { verdict: "deny", policy: [SENTENCE], carries: "personal data" },
    });
    const w = world(opa, {
      checkUrl: check.url,
      sentry: false,
      access: {
        read: "allow",
        write: "allow",
        overrides: { issue_write: "block" },
      },
    });
    expect(await w.send("add_issue_comment", COMMENT)).toBe("allow");
    expect(check.asked).toEqual([]);
  });

  // TEST_SCENARIO: the tool rules block the tool. The call is refused as blocked, and the check is never asked.
  it("never asks the check about a call the policy refuses", async () => {
    const w = world(opa, {
      checkUrl: check.url,
      access: {
        read: "allow",
        write: "allow",
        overrides: { add_issue_comment: "block" },
      },
    });
    expect(messageOf(await w.send("add_issue_comment", COMMENT))).toContain(
      'the tool "add_issue_comment" is blocked for this agent',
    );
    expect(check.asked).toEqual([]);
  });

  // TEST_SCENARIO: the tool asks for approval and the check refuses its data. The call is refused at once and nobody is asked, so no approval can release it.
  it("refuses before asking when the check refuses an asked call", async () => {
    check.answer({
      status: 200,
      body: { verdict: "deny", policy: [SENTENCE], carries: "personal data" },
    });
    const w = world(opa, {
      checkUrl: check.url,
      access: { read: "allow", write: "ask", overrides: {} },
    });
    expect(messageOf(await w.send("add_issue_comment", COMMENT))).toContain(
      `the company security policy says: "${SENTENCE}"`,
    );
    expect(w.approvals.inserts).toBe(0);
    expect(check.asked).toHaveLength(1);
  });

  // TEST_SCENARIO: the tool asks for approval and the check allows its data. The check is asked first, then the approval is filed; approving it sends the call on to the egress rules with no second check.
  it("checks an asked call before the approval, and the approval sends it", async () => {
    const w = world(opa, {
      checkUrl: check.url,
      access: { read: "allow", write: "ask", overrides: {} },
    });
    const sent = w.send("add_issue_comment", COMMENT);
    await vi.waitFor(() => expect(w.approvals.inserts).toBe(1));
    expect(check.asked).toHaveLength(1);
    await w.approve();
    expect(await sent).toBe("allow");
    expect(w.ruleReads).toEqual([HOST]);
    expect(check.asked).toHaveLength(1);
  });

  // TEST_SCENARIO: an Agent whose own Sentry switch is off was launched by an Agent with Sentry on. It has Sentry on, by the same read every decision takes, so its call is checked and the check's deny refuses it.
  it("checks the call of an Agent whose launcher has Sentry on", async () => {
    check.answer({
      status: 200,
      body: { verdict: "deny", policy: [SENTENCE], carries: "personal data" },
    });
    const w = world(opa, {
      checkUrl: check.url,
      sentry: false,
      launcher: true,
    });
    expect(messageOf(await w.send("add_issue_comment", COMMENT))).toContain(
      `the company security policy says: "${SENTENCE}"`,
    );
    expect(check.asked).toHaveLength(1);
  });

  // TEST_SCENARIO: the gate reads agent-1's switch as on for the request, and the switch is turned off right after. The check is asked by the request's one answer, without reading the switch again, so the call that was decided with Sentry on is not sent without the check: its deny refuses it.
  it("asks the check by the request's one answer for the switch", async () => {
    check.answer({
      status: 200,
      body: { verdict: "deny", policy: [SENTENCE], carries: "personal data" },
    });
    const w = world(opa, {
      checkUrl: check.url,
      switchOffAfterFirstRead: true,
    });
    expect(messageOf(await w.send("add_issue_comment", COMMENT))).toContain(
      `the company security policy says: "${SENTENCE}"`,
    );
    expect(check.asked).toHaveLength(1);
  });

  // TEST_SCENARIO: an Agent with Sentry off, whose grant limits its tool calls, and a check that would allow. Nothing of the call is sent to the check, and the call goes on as the tool rules decide.
  it("sends nothing of an Agent with Sentry off to the check", async () => {
    const w = world(opa, {
      checkUrl: check.url,
      sentry: false,
      access: {
        read: "allow",
        write: "allow",
        overrides: { issue_write: "block" },
      },
    });
    expect(await w.send("add_issue_comment", COMMENT)).toBe("allow");
    expect(check.asked).toEqual([]);
  });

  // TEST_SCENARIO: the Agent cannot be read just now when its name is read for the check. The call is refused with a retry and nothing is sent to the check.
  it("refuses a call when the Agent cannot be read", async () => {
    const w = world(opa, { checkUrl: check.url, agentReadFails: true });
    expect(messageOf(await w.send("add_issue_comment", COMMENT))).toContain(
      "could not be checked against the company security policy just now",
    );
    expect(check.asked).toEqual([]);
    expect(w.ruleReads).toEqual([]);
  });

  // TEST_SCENARIO: the install names a check but has no token for it (its Secret is missing). Every call the check would be asked about is refused with a retry, and nothing is sent.
  it("refuses a call when the install has no data check token", async () => {
    const w = world(opa, { checkUrl: check.url, token: null });
    expect(messageOf(await w.send("add_issue_comment", COMMENT))).toContain(
      "Retry in a few seconds.",
    );
    expect(check.asked).toEqual([]);
    expect(w.ruleReads).toEqual([]);
  });

  // TEST_SCENARIO: the check answers with a redirect to another address. The question is not sent there: the call is refused with a retry, as for any answer that is not a verdict.
  it("never follows a redirect of the check to another address", async () => {
    const elsewhere = await startFakeCheck();
    try {
      check.answer({ redirect: `${elsewhere.url}/v1/data-check` });
      const w = world(opa, { checkUrl: check.url });
      expect(messageOf(await w.send("add_issue_comment", COMMENT))).toContain(
        "could not be checked against the company security policy",
      );
      expect(check.asked).toHaveLength(1);
      expect(elsewhere.asked).toEqual([]);
    } finally {
      await elsewhere.stop();
    }
  });

  // TEST_SCENARIO: the check gives no verdict because the call's data is larger than it reads. A retry of the same call is refused again, so the text says why and asks for no retry; any other undecided answer still asks for one.
  it("refuses a call too large to check without asking for a retry", async () => {
    check.answer({
      status: 200,
      body: {
        verdict: "undecided",
        reason:
          "the arguments are too large to classify (more than 16000 characters)",
      },
    });
    const w = world(opa, { checkUrl: check.url });
    const text = messageOf(await w.send("add_issue_comment", COMMENT));
    expect(text).toContain(
      'the data this call carries on the Connection "github" is larger than can be checked against the company security policy, so the call was not made. Send the data in smaller calls.',
    );
    expect(text).not.toMatch(/retry/i);
    expect(text).not.toMatch(MECHANISM);
    expect(w.ruleReads).toEqual([]);
  });

  // TEST_SCENARIO: an Agent sends a batch of more tool calls than the data check reads for one request. The check reads one call at a time for every Agent, so the batch is refused before any call is asked about, with a text that says how many calls a request may carry and asks for no retry. A batch of that many calls is checked.
  it("refuses a batch of more calls than the check reads for one request", async () => {
    const w = world(opa, { checkUrl: check.url });
    const refused = (await w.sendBatch(Array(17).fill(COMMENT))) as {
      response: { body: string };
    };
    const answers = JSON.parse(refused.response.body) as {
      error: { message: string };
    }[];
    expect(answers).toHaveLength(17);
    const text = answers[0]!.error.message;
    expect(text).toContain(
      'this request carries 17 tool calls on the Connection "github", and the data of at most 16 is checked for one request, so no request of this batch was sent. Send at most 16 tool calls in one request.',
    );
    expect(text).not.toMatch(/retry/i);
    expect(text).not.toMatch(MECHANISM);
    expect(check.asked).toEqual([]);
    expect(w.ruleReads).toEqual([]);

    expect(await w.sendBatch(Array(16).fill(COMMENT))).toBe("allow");
    expect(check.asked).toHaveLength(16);
  });

  // TEST_SCENARIO: the request names two hosts, the TLS server name and another Host header, each with a grant of its own. The second grant blocks the tool, so the call is refused, and the check is asked about neither host.
  it("never asks the check when the policy refuses the call on another host", async () => {
    const w = world(opa, {
      checkUrl: check.url,
      second: {
        read: "allow",
        write: "allow",
        overrides: { add_issue_comment: "block" },
      },
    });
    expect(
      messageOf(await w.send("add_issue_comment", COMMENT, OTHER)),
    ).toContain('the tool "add_issue_comment" is blocked for this agent');
    expect(check.asked).toEqual([]);
  });

  // TEST_SCENARIO: the request names two hosts and the policy allows the call on both. The check is asked once for each, with that host and its Connection, and a deny of either one refuses the call.
  it("asks the check about the call on every host the request names", async () => {
    const w = world(opa, {
      checkUrl: check.url,
      second: { read: "allow", write: "allow", overrides: {} },
    });
    expect(await w.send("add_issue_comment", COMMENT, OTHER)).toBe("allow");
    expect(
      check.asked.map(({ body }) => [body.host, body.connection]).sort(),
    ).toEqual([
      [HOST, { id: "conn-a", name: "github" }],
      [OTHER, { id: "conn-b", name: "other" }],
    ]);
    check.asked.length = 0;
    check.answer((body) =>
      body.host === OTHER
        ? {
            status: 200,
            body: {
              verdict: "deny",
              policy: [SENTENCE],
              carries: "an address",
            },
          }
        : { status: 200, body: { verdict: "allow" } },
    );
    expect(
      messageOf(await w.send("add_issue_comment", COMMENT, OTHER)),
    ).toContain('on the Connection "other" was not made');
    expect(check.asked).toHaveLength(2);
  });
});
