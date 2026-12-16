// TEST_OVERVIEW: the company rules an Agent's tool access shows, read-only, from the rules Sentry wrote for the current policy version: exactly the rules that cover the Agent on the Connection's MCP server. A rule that names no Agent or this Agent covers it; one that names no operation covers every call and is shown once for the Agent; one that names a tool or an operation on the Connection's host shows under it, with its kind, and one on another host does not. An Agent with Sentry off, or a Connection that is not one of its MCP Connections, gets none.
import { describe, expect, it } from "vitest";
import { createCompanyRulesReader } from "../../modules/company-policy/services/company-policy-service.js";
import { memoryCompanyPolicyRepository } from "../helpers/company-policy.js";

const HOST = "api.githubcopilot.com";

async function readerWith(opts: { sentry?: boolean } = {}) {
  const repo = memoryCompanyPolicyRepository();
  await repo.save("the policy", { sub: "op", email: null });
  await repo.replaceRules(1, [
    {
      text: "Only testers may close issues.",
      kind: "restrict",
      operations: [{ host: HOST, tool: "issue_write", operation: "close" }],
      agents: [],
      roles: ["tester"],
    },
    {
      text: "Developers and testers may comment.",
      kind: "grant",
      operations: [{ host: HOST, tool: "add_issue_comment", operation: null }],
      agents: [],
      roles: ["developer", "tester"],
    },
    {
      text: "The QA sign-off agent is used by testers only.",
      kind: "restrict",
      operations: [],
      agents: ["agent-q"],
      roles: ["tester"],
    },
    {
      text: "The workbench never closes elsewhere.",
      kind: "restrict",
      operations: [
        { host: "other.example.com", tool: "issue_write", operation: null },
      ],
      agents: [],
      roles: ["tester"],
    },
    {
      text: "Another agent is for developers.",
      kind: "restrict",
      operations: [],
      agents: ["agent-other"],
      roles: ["developer"],
    },
  ]);
  return createCompanyRulesReader({
    repo,
    sentryOn: async () => opts.sentry ?? true,
    mcpHostOf: async (_agentId, connectionId) =>
      connectionId === "conn-a" ? HOST : null,
  });
}

describe("the company rules an Agent's tool access shows", () => {
  // TEST_SCENARIO: the QA Agent on its GitHub Connection: its own Agent rule once, and the operation and tool rules of that host, but not the other host's rule nor another Agent's.
  it("reads exactly the covering rules", async () => {
    const reader = await readerWith();
    expect(
      await reader.forAgent({ agentId: "agent-q", connectionId: "conn-a" }),
    ).toEqual({
      version: 1,
      agentWide: [
        {
          text: "The QA sign-off agent is used by testers only.",
          kind: "restrict",
          roles: ["tester"],
        },
      ],
      tools: [
        {
          tool: "issue_write",
          operation: "close",
          text: "Only testers may close issues.",
          kind: "restrict",
          roles: ["tester"],
        },
        {
          tool: "add_issue_comment",
          operation: null,
          text: "Developers and testers may comment.",
          kind: "grant",
          roles: ["developer", "tester"],
        },
      ],
    });
    const other = await reader.forAgent({
      agentId: "agent-w",
      connectionId: "conn-a",
    });
    expect(other.agentWide).toEqual([]);
    expect(other.tools).toHaveLength(2);
  });

  // TEST_SCENARIO: an Agent with Sentry off is not decided by company rules, and a Connection the Agent does not hold has no host to match, so both show none.
  it("shows none where no company rule decides", async () => {
    const off = await readerWith({ sentry: false });
    expect(
      await off.forAgent({ agentId: "agent-q", connectionId: "conn-a" }),
    ).toEqual({ version: 1, agentWide: [], tools: [] });
    const on = await readerWith();
    expect(
      await on.forAgent({ agentId: "agent-q", connectionId: "conn-x" }),
    ).toEqual({ version: 1, agentWide: [], tools: [] });
  });
});
