// @vitest-environment happy-dom
// TEST_OVERVIEW: What the web app says about an Agent's MCP connections outside the tool access dialog. No connection's row names a tool mode or carries a mark for one, whatever mode the connection was left in, since tool access belongs to each Agent's grant; a GitHub connection keeps its own Full access mark. The warning shown when an Agent is shared with a chat says what the people in the chat can do through each connection, read from that Agent's own grant.
import type {
  AgentConnections,
  ConnectionToolAccess,
  ConnectionView,
} from "api-server-api";
import { shippedToolOperationsWith } from "api-server-api";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { AgentView } from "../../types.js";

const server = vi.hoisted(() => ({
  connections: [] as unknown[],
  grants: undefined as unknown,
}));

vi.mock("../../modules/connections/api/queries.js", () => ({
  useAppConnections: () => ({ data: server.connections }),
}));
vi.mock("../../modules/agents/api/queries.js", () => ({
  useAgentConnections: (agentId: string | null) => ({
    data: agentId ? server.grants : undefined,
  }),
}));
vi.mock("../../modules/satellites/api/queries.js", () => ({
  useSatellites: () => ({ data: [] }),
}));

const { BindSharingText } =
  await import("../../modules/agents/components/bind/bind-sharing-text.js");
const { useAgentToolAccess } =
  await import("../../modules/agents/hooks/use-agent-shared-access.js");
const { StatusBadges } =
  await import("../../modules/connections/components/catalog-connection-row.js");
const { connectionDetail } =
  await import("../../modules/connections/lib/connection-detail.js");

const ALL_MODES = ["allow-all", "read-only", "needs-approval"] as const;

const toolAccess = (
  over: Partial<ConnectionToolAccess> = {},
): ConnectionToolAccess => ({
  mode: "read-only",
  modes: ALL_MODES,
  defaultMode: "read-only",
  operations: shippedToolOperationsWith().names,
  tools: null,
  listedAt: null,
  listError: null,
  ...over,
});

const slack = (over: Partial<ConnectionToolAccess> = {}): ConnectionView =>
  ({
    id: "conn-slack",
    name: "my-slack",
    templateId: "slack",
    authKind: "oauth",
    status: "active",
    accountLabel: "ada@acme.example",
    toolAccess: toolAccess(over),
  }) as ConnectionView;

const customMcp = (over: Partial<ConnectionToolAccess> = {}): ConnectionView =>
  ({
    id: "conn-notes",
    name: "my-notes",
    templateId: "custom-mcp-none",
    authKind: "header",
    status: "active",
    toolAccess: toolAccess({
      mode: "allow-all",
      defaultMode: "allow-all",
      ...over,
    }),
  }) as ConnectionView;

const badges = (c: ConnectionView) =>
  renderToStaticMarkup(createElement(StatusBadges, { connection: c }));

const reach = (c: ConnectionView) => connectionDetail(c).reach?.text;

describe("an MCP connection's row", () => {
  // TEST_SCENARIO: tool access belongs to each Agent's grant, so no connection names a mode or carries a mode mark, whatever mode it was left in.
  it("names no mode on any MCP connection", () => {
    for (const c of [
      slack(),
      slack({ mode: "allow-all" }),
      customMcp(),
      customMcp({ mode: "needs-approval" }),
    ]) {
      expect(badges(c)).toBe("");
      expect(reach(c)).toBeUndefined();
    }
  });

  // TEST_SCENARIO: a GitHub connection keeps its own "Full access" mark, which is not a tool mode.
  it("keeps GitHub's full access mark", () => {
    const github = {
      id: "conn-gh",
      name: "github",
      templateId: "github",
      authKind: "oauth",
      status: "active",
      fullAccess: true,
    } as ConnectionView;
    expect(badges(github)).toContain("Full access");
  });
});

describe("sharing an agent that holds MCP connections with a chat", () => {
  const text = (
    connections: { name: string; reach: "reads" | "asks" | "writes" }[],
  ) => {
    const host = document.createElement("div");
    host.innerHTML = renderToStaticMarkup(
      createElement(BindSharingText, {
        agentName: "helper",
        connectionNames: connections.map((c) => c.name),
        toolAccess: connections,
        audience: {
          kind: "slack-channel",
          id: "C1",
          name: "team",
        } as never,
        whisper: false,
      }),
    );
    return host.textContent ?? "";
  };

  // TEST_SCENARIO: a read-only Slack Account still lets the people in the chat read the owner's Slack through the agent, so the warning stays and says exactly that, and that nothing can be changed.
  it("says a read-only connection lets them read and change nothing", () => {
    const shown = text([{ name: "my-slack", reach: "reads" }]);
    expect(shown).toContain("ask it to use it, with your access.");
    expect(shown).toContain(
      "my-slack is read only: through it they can read what you can read, and change nothing.",
    );
    expect(shown).not.toContain("post");
  });

  // TEST_SCENARIO: with allow all the people in the chat can make the agent post as the owner, and with needs approval they can read while every other call waits for someone, so the warning says each.
  it("says what allow all and needs approval let them do", () => {
    const shown = text([
      { name: "my-slack", reach: "writes" },
      { name: "my-notes", reach: "asks" },
    ]);
    expect(shown).toContain(
      "Through my-slack they can also post and change things as you.",
    );
    expect(shown).toContain(
      "Through my-notes they can read what you can read, and every other tool call waits until someone approves it.",
    );
  });

  // TEST_SCENARIO: the connections are known but their tool access is not, because the grants are still loading or failed to load, so the warning does not read as if nothing could post and says that some may.
  it("warns that some may post while the tool access is unknown", () => {
    const host = document.createElement("div");
    host.innerHTML = renderToStaticMarkup(
      createElement(BindSharingText, {
        agentName: "helper",
        connectionNames: ["my-slack"],
        toolAccess: null,
        audience: {
          kind: "slack-channel",
          id: "C1",
          name: "team",
        } as never,
        whisper: false,
      }),
    );
    expect(host.textContent).toContain(
      "Through some of them they may also post and change things as you.",
    );
  });

  const sharedAccess = () => {
    let shared: ReturnType<typeof useAgentToolAccess> = null;
    function Probe() {
      shared = useAgentToolAccess({
        id: "agent-standup",
        grantedConnectionIds: ["conn-slack", "conn-notes"],
      } as AgentView);
      return null;
    }
    const root = createRoot(document.createElement("div"));
    act(() => root.render(createElement(Probe)));
    act(() => root.unmount());
    return shared;
  };

  // TEST_SCENARIO: the warning reads this Agent's own grant of each connection, not the connection's mode: a Slack Account left in allow all that this Agent may only read is read only here, and a connection where this Agent writes without asking says so.
  it("reads the Agent's own grant", () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    server.connections = [slack({ mode: "allow-all" }), customMcp()];
    server.grants = {
      agentId: "agent-standup",
      connections: [
        {
          connectionId: "conn-slack",
          grantedAt: "2026-11-24T00:00:00Z",
          preferred: false,
          toolAccess: { read: "allow", write: "block", overrides: {} },
        },
        {
          connectionId: "conn-notes",
          grantedAt: "2026-11-24T00:00:00Z",
          preferred: false,
          toolAccess: { read: "allow", write: "allow", overrides: {} },
        },
      ],
    } satisfies AgentConnections;

    expect(sharedAccess()).toEqual([
      { name: "my-slack", reach: "reads" },
      { name: "my-notes", reach: "writes" },
    ]);
  });
});
