// TEST_OVERVIEW: the rules of an Agent's own policy that its tool access shows, read-only, from the rules Sentry wrote for the current version: exactly the rules that cover the Agent on the Connection's MCP server, each with its kind. One that names no operation covers every call and is shown once for the Agent; one that names a tool or an operation on the Connection's host shows under it, and one on another host does not. Another Agent's rules never show. An Agent with Sentry off, or a Connection that is not one of its MCP Connections, gets none.
import { describe, expect, it } from "vitest";
import { createAgentPolicyRulesReader } from "../../modules/agent-policy/services/agent-policy-service.js";
import { memoryAgentPolicyRepository } from "../helpers/agent-policy.js";

const HOST = "api.githubcopilot.com";

async function readerWith(opts: { sentry?: boolean } = {}) {
  const repo = memoryAgentPolicyRepository();
  await repo.save("agent-q", "the policy", { sub: "owner", email: null });
  await repo.replaceRules("agent-q", 1, [
    {
      text: "Only testers close an issue.",
      kind: "restrict",
      operations: [{ host: HOST, tool: "issue_write", operation: "close" }],
      roles: ["tester"],
    },
    {
      text: "Developers may comment.",
      kind: "grant",
      operations: [{ host: HOST, tool: "add_issue_comment", operation: null }],
      roles: ["developer"],
    },
    {
      text: "This agent is used by testers only.",
      kind: "restrict",
      operations: [],
      roles: ["tester"],
    },
    {
      text: "Elsewhere only testers.",
      kind: "restrict",
      operations: [
        { host: "other.example.com", tool: "issue_write", operation: null },
      ],
      roles: ["tester"],
    },
  ]);
  await repo.save("agent-w", "the workbench's", { sub: "owner", email: null });
  await repo.replaceRules("agent-w", 1, [
    {
      text: "The workbench is for developers.",
      kind: "restrict",
      operations: [],
      roles: ["developer"],
    },
  ]);
  return createAgentPolicyRulesReader({
    repo,
    sentryOn: async () => opts.sentry ?? true,
    mcpHostOf: async (_agentId, connectionId) =>
      connectionId === "conn-a" ? HOST : null,
  });
}

describe("an Agent's policy rules on its tool access", () => {
  // TEST_SCENARIO: the QA Agent on its GitHub Connection: its rule of every call once, and the operation and tool rules of that host with their kinds, but not the other host's rule nor the workbench's.
  it("reads exactly the covering rules", async () => {
    const read = await readerWith();
    expect(await read({ agentId: "agent-q", connectionId: "conn-a" })).toEqual({
      version: 1,
      agentWide: [
        {
          text: "This agent is used by testers only.",
          kind: "restrict",
          roles: ["tester"],
        },
      ],
      tools: [
        {
          tool: "issue_write",
          operation: "close",
          text: "Only testers close an issue.",
          kind: "restrict",
          roles: ["tester"],
        },
        {
          tool: "add_issue_comment",
          operation: null,
          text: "Developers may comment.",
          kind: "grant",
          roles: ["developer"],
        },
      ],
    });
  });

  // TEST_SCENARIO: an Agent with Sentry off is not decided by its policy, and a Connection the Agent does not hold has no host to match, so both show none.
  it("shows none where the policy does not decide", async () => {
    const off = await readerWith({ sentry: false });
    expect(await off({ agentId: "agent-q", connectionId: "conn-a" })).toEqual({
      version: 1,
      agentWide: [],
      tools: [],
    });
    const on = await readerWith();
    expect(await on({ agentId: "agent-q", connectionId: "conn-x" })).toEqual({
      version: 1,
      agentWide: [],
      tools: [],
    });
  });
});
