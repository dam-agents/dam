// TEST_OVERVIEW: the in-cluster Sentry API's read of an Agent's MCP Connections, over HTTP: each with its MCP host and the operations of each of its tools that has them, which Sentry checks the rules it splits from a policy against. Nothing else of a grant is in the answer. An Agent the install does not hold is 404, and a request without the install's service token is refused before anything is read.
import { describe, expect, it, vi } from "vitest";
import { createSentryApi } from "../../apps/sentry-api/app.js";

const TOKEN = "sentry-service-token-of-the-install";
const GITHUB = {
  connection: "conn-github",
  name: "github",
  template: "github",
  host: "api.githubcopilot.com",
  tools: [{ name: "issue_write", readOnly: false }],
  operations: { issue_write: ["create", "close", "reopen"] },
  rules: [],
};

function world() {
  const targets = vi.fn(async (agentId: string) =>
    agentId === "agent-1" ? [GITHUB] : null,
  );
  const app = createSentryApi({
    token: TOKEN,
    agents: {
      list: async () => {
        throw new Error("not read here");
      },
    },
    toolRules: {
      targets,
      write: async () => {
        throw new Error("not written here");
      },
    },
    companyPolicy: {
      read: async () => {
        throw new Error("not read here");
      },
      write: async () => {
        throw new Error("not written here");
      },
    },
    agentPolicy: {
      read: async () => {
        throw new Error("not read here");
      },
      write: async () => {
        throw new Error("not written here");
      },
    },
  });
  const get = (agentId: string, token: string | null = TOKEN) =>
    app.request(`/internal/sentry/agents/${agentId}/tool-rules`, {
      headers: token === null ? {} : { authorization: `Bearer ${token}` },
    });
  return { targets, get };
}

describe("the Sentry API's read of an Agent's MCP Connections", () => {
  // TEST_SCENARIO: agent-1 holds a GitHub MCP Connection: the answer names its host and the operations of issue_write, and nothing else.
  it("answers each MCP Connection's host and operations", async () => {
    const res = await world().get("agent-1");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      agentId: "agent-1",
      connections: [GITHUB],
    });
  });

  // TEST_SCENARIO: an Agent the install does not hold is 404.
  it("answers 404 for an Agent the install does not hold", async () => {
    const res = await world().get("agent-gone");
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ error: "not-found" });
  });

  // TEST_SCENARIO: a request with no bearer, or with another token, is refused with 401 and the Connections are not read.
  it.each([
    ["no token", null],
    ["another token", "not-the-token"],
  ])("refuses a request with %s", async (_what, token) => {
    const w = world();
    const res = await w.get("agent-1", token);
    expect(res.status).toBe(401);
    expect(w.targets).not.toHaveBeenCalled();
  });
});
