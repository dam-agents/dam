// TEST_OVERVIEW: the in-cluster Sentry API's agent policies, over HTTP, with the agent policy's services and an in-memory store behind it. Sentry reads the policy an Agent's owner saved, empty at version 0 before any save, 404 for an Agent the install does not hold and 409 for one with Sentry off, and writes the rules it split from one version of it, scoped to that Agent; every request without the install's service token is refused. A write for the version the Agent's policy holds replaces that Agent's rules and no other Agent's, tells the tool-access policy's sync, and reaches the security log without the rules' words; a write for a version the policy no longer holds is refused as stale. Only rules that grant or restrict operations of the Agent's own MCP Connections are taken: a data rule, a missing kind or role, another Agent, or an operation the Agent's Connections do not have is refused.
import { afterEach, describe, expect, it, vi } from "vitest";
import * as securityLogModule from "../../core/security-log.js";
import { createSentryApi } from "../../apps/sentry-api/app.js";
import {
  agentPolicyOf,
  createAgentPolicyForUser,
  createAgentPolicyRulesWriter,
} from "../../modules/agent-policy/services/agent-policy-service.js";
import { memoryAgentPolicyRepository } from "../helpers/agent-policy.js";

const TOKEN = "sentry-service-token-of-the-install";
const HOST = "api.githubcopilot.com";

const ONLY_TESTERS_CLOSE = {
  text: "Only testers close an issue.",
  kind: "restrict",
  operations: [{ host: HOST, tool: "issue_write", operation: "close" }],
  roles: ["tester"],
};
const DEVELOPERS_LABEL = {
  text: "Developers may label issues.",
  kind: "grant",
  operations: [{ host: HOST, tool: "issue_write", operation: "label" }],
  roles: ["developer"],
};
const TESTERS_ONLY = {
  text: "This agent is used by testers only.",
  kind: "restrict",
  operations: [],
  roles: ["tester"],
};

function world() {
  const repo = memoryAgentPolicyRepository();
  const changed = vi.fn(async () => {});
  const agents: Record<string, { sentry: boolean }> = {
    "agent-q": { sentry: true },
    "agent-w": { sentry: true },
    "agent-off": { sentry: false },
  };
  const owner = createAgentPolicyForUser({
    repo,
    forConnection: () => Promise.reject(new Error("not in this test")),
  })({
    sub: "owner-1",
    email: "owner@platform.local",
  });
  const rules = createAgentPolicyRulesWriter({
    repo,
    changed,
    targetsOf: async (agentId) =>
      agentId in agents
        ? [
            {
              host: HOST,
              operations: { issue_write: ["close", "label", "edit"] },
            },
          ]
        : null,
  });
  const app = createSentryApi({
    token: TOKEN,
    agents: { list: () => Promise.reject(new Error("not in this test")) },
    toolRules: {
      targets: () => Promise.reject(new Error("not in this test")),
      write: () => Promise.reject(new Error("not in this test")),
    },
    companyPolicy: {
      read: () => Promise.reject(new Error("not in this test")),
      write: () => Promise.reject(new Error("not in this test")),
    },
    agentPolicy: {
      read: async (agentId) => {
        const agent = agents[agentId];
        if (!agent) return "not-found";
        if (!agent.sentry) return "sentry-off";
        return agentPolicyOf(repo, agentId);
      },
      write: (agentId, version, written) =>
        rules.write(agentId, version, written),
    },
  });
  const headers = (token: string | null) => ({
    "content-type": "application/json",
    ...(token !== null ? { authorization: `Bearer ${token}` } : {}),
  });
  const put = (agentId: string, body: unknown, token: string | null = TOKEN) =>
    app.request(`/internal/sentry/agents/${agentId}/policy-rules`, {
      method: "PUT",
      headers: headers(token),
      body: JSON.stringify(body),
    });
  const get = (agentId: string, token: string | null = TOKEN) =>
    app.request(`/internal/sentry/agents/${agentId}/policy`, {
      headers: headers(token),
    });
  return { repo, changed, owner, put, get };
}

describe("the Sentry API's agent policies", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // TEST_SCENARIO: a request with no bearer, or with another token, is refused with 401, for the read and the write, and nothing is written.
  it("refuses a request without the service token", async () => {
    const w = world();
    await w.owner.save({ agentId: "agent-q", text: "Only testers close." });
    for (const token of [null, "someone-elses-token-of-16"]) {
      expect(
        (await w.put("agent-q", { version: 1, rules: [] }, token)).status,
      ).toBe(401);
      expect((await w.get("agent-q", token)).status).toBe(401);
    }
    expect(w.repo.writes).toBe(0);
  });

  // TEST_SCENARIO: before the owner saves, the policy reads empty at version 0; an Agent the install does not hold is 404, and one with Sentry off is 409 sentry-off.
  it("reads an empty policy, an unknown Agent and one with Sentry off", async () => {
    const w = world();
    const empty = await w.get("agent-q");
    expect(empty.status).toBe(200);
    expect(await empty.json()).toEqual({
      agentId: "agent-q",
      text: "",
      version: 0,
      rulesVersion: null,
      rules: [],
    });
    expect((await w.get("agent-none")).status).toBe(404);
    const off = await w.get("agent-off");
    expect(off.status).toBe(409);
    expect((await off.json()).error).toBe("sentry-off");
  });

  // TEST_SCENARIO: the owner saves version 1; Sentry reads it, splits it and writes its rules for that Agent. The read shows them, each with its kind, and the sync is told; the security log names the Agent, the version and the count, never the clauses.
  it("writes the rules split from a version", async () => {
    const log = vi.spyOn(securityLogModule, "securityLog");
    const w = world();
    await w.owner.save({
      agentId: "agent-q",
      text: "Only testers close an issue. Developers may label issues.",
    });
    expect(await (await w.get("agent-q")).json()).toMatchObject({
      text: "Only testers close an issue. Developers may label issues.",
      version: 1,
      rulesVersion: null,
      rules: [],
    });
    const answer = await w.put("agent-q", {
      version: 1,
      rules: [ONLY_TESTERS_CLOSE, DEVELOPERS_LABEL, TESTERS_ONLY],
    });
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({ version: 1, written: 3 });
    expect(w.changed).toHaveBeenCalledTimes(1);
    expect(await (await w.get("agent-q")).json()).toEqual({
      agentId: "agent-q",
      text: "Only testers close an issue. Developers may label issues.",
      version: 1,
      rulesVersion: 1,
      rules: [ONLY_TESTERS_CLOSE, DEVELOPERS_LABEL, TESTERS_ONLY],
    });
    const entry = log.mock.calls.find(
      ([, event]) => event === "agent_policy.rules_written",
    );
    expect(entry?.[2]).toMatchObject({
      agentId: "agent-q",
      detail: { version: 1, rules: 3 },
    });
    expect(JSON.stringify(entry)).not.toContain("testers");
  });

  // TEST_SCENARIO: the rules are scoped to their Agent: writing the workbench's rules leaves the QA Agent's as they were, and a new version of the QA Agent's replaces only its own.
  it("scopes the rules to their Agent", async () => {
    const w = world();
    await w.owner.save({ agentId: "agent-q", text: "q1" });
    await w.owner.save({ agentId: "agent-w", text: "w1" });
    await w.put("agent-q", { version: 1, rules: [ONLY_TESTERS_CLOSE] });
    await w.put("agent-w", { version: 1, rules: [DEVELOPERS_LABEL] });
    await w.owner.save({ agentId: "agent-q", text: "q2" });
    expect((await w.put("agent-q", { version: 2, rules: [] })).status).toBe(
      200,
    );
    expect((await (await w.get("agent-q")).json()).rules).toEqual([]);
    expect((await (await w.get("agent-w")).json()).rules).toEqual([
      DEVELOPERS_LABEL,
    ]);
  });

  // TEST_SCENARIO: the owner saved version 2 while Sentry split version 1: its write is refused as stale and nothing changes; a write for a version never saved is stale too, and one for an Agent the install does not hold is 404.
  it("refuses rules for a version the policy no longer holds", async () => {
    const w = world();
    await w.owner.save({ agentId: "agent-q", text: "v1" });
    await w.owner.save({ agentId: "agent-q", text: "v2" });
    for (const version of [1, 3]) {
      const stale = await w.put("agent-q", {
        version,
        rules: [ONLY_TESTERS_CLOSE],
      });
      expect(stale.status).toBe(409);
      expect((await stale.json()).error).toBe("stale-version");
    }
    expect((await w.put("agent-none", { version: 1, rules: [] })).status).toBe(
      404,
    );
    expect(w.repo.writes).toBe(0);
    expect(w.changed).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: only rules that grant or restrict operations of the Agent's own Connections are taken. A data rule, a rule with no kind, another kind, no role, Agents of its own, a host the Agent has no MCP Connection on, an operation its tool does not read, a field of code, or a version that is not a positive number is refused with 400, and nothing is written.
  it("takes only grants and restricts of the Agent's own operations", async () => {
    const w = world();
    await w.owner.save({ agentId: "agent-q", text: "v1" });
    const { kind: _, ...noKind } = ONLY_TESTERS_CLOSE;
    for (const body of [
      {
        version: 1,
        rules: [{ text: "Personal data stays inside.", dg_rules: ["DG-001"] }],
      },
      { version: 1, rules: [{ ...ONLY_TESTERS_CLOSE, dg_rules: ["DG-001"] }] },
      { version: 1, rules: [noKind] },
      { version: 1, rules: [{ ...ONLY_TESTERS_CLOSE, kind: "allow" }] },
      { version: 1, rules: [{ ...ONLY_TESTERS_CLOSE, roles: [] }] },
      { version: 1, rules: [{ ...ONLY_TESTERS_CLOSE, agents: ["agent-w"] }] },
      {
        version: 1,
        rules: [
          {
            ...ONLY_TESTERS_CLOSE,
            operations: [
              {
                host: "other.example.com",
                tool: "issue_write",
                operation: null,
              },
            ],
          },
        ],
      },
      {
        version: 1,
        rules: [
          {
            ...ONLY_TESTERS_CLOSE,
            operations: [
              { host: HOST, tool: "issue_write", operation: "burn" },
            ],
          },
        ],
      },
      { version: 1, rules: [{ ...ONLY_TESTERS_CLOSE, rego: "allow := true" }] },
      { version: 0, rules: [ONLY_TESTERS_CLOSE] },
    ]) {
      const answer = await w.put("agent-q", body);
      expect(answer.status).toBe(400);
      expect((await answer.json()).error).toBe("bad-request");
    }
    expect(w.repo.writes).toBe(0);
  });
});
