// @vitest-environment happy-dom
// TEST_OVERVIEW: Where an MCP connection's tool access shows, per Agent. On an Agent's Connections the rows stay as they are, the line under the name says this Agent's access, Tool access opens the dialog for this Agent, and "Writes without asking" marks a grant that lets a tool write without asking. On the Connections page the row is the account only, with no mode and no connection-wide Tool access; "Used by N agents" opens a list inside the row with each Agent's access and its own Tool access, the Agents that write without asking first, six at first and the rest behind "Show N more", and the row counts the Agents that write without asking. Every tool rule counts, also one on a tool the tool list does not name. The platform connection's row instead says whether the Agent acts as the owner or as itself. Acting as its owner it offers no button: the app has no way to make an Agent act as its owner. Acting as itself, its owner gets Change, the switches granted to the Agent's own key, kept as one list. A sub-agent holds an MCP connection as its parent holds it: its rows say the access and offer no Tool access, on the Connections page its Tool access is off and says where to change it, and only its platform connection, which is its own, keeps Change.
import {
  ALL_KEY_SWITCH_IDS,
  type ConnectionView,
  type GrantScope,
  type GrantToolAccess,
  KEY_SWITCHES,
  platformOwnScope,
  type ToolRule,
} from "api-server-api";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ConnectionRowDetail } from "../../modules/connections/components/connection-row-detail.js";
import type { GrantDetails } from "../../modules/connections/components/default-accounts-callout.js";
import type { ConnectionHolder } from "../../modules/connections/hooks/use-connection-holders.js";
import { catalogRowScope } from "../../modules/connections/hooks/use-grant-row-scope.js";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

const server = vi.hoisted(() => ({ saved: [] as unknown[] }));

vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../../modules/connections/components/connection-icon.js", () => ({
  ConnectionIcon: () => null,
}));
vi.mock("../../modules/connections/api/mutations.js", () => ({
  useSetGrantToolAccess: () => ({
    isPending: false,
    error: null,
    mutateAsync: async (vars: unknown) => {
      server.saved.push(vars);
    },
  }),
  useRefreshConnectionTools: () => ({
    isPending: false,
    error: null,
    data: undefined,
    mutate: () => {},
  }),
  useSetGrantScope: () => ({
    isPending: false,
    error: null,
    mutateAsync: async (vars: unknown) => {
      server.saved.push(vars);
    },
  }),
}));
vi.mock(
  "../../modules/connections/hooks/use-connection-maintenance.js",
  () => ({
    useConnectionMaintenance: () => ({
      rowActions: () => undefined,
      updating: null,
      closeUpdate: () => {},
    }),
  }),
);

const { GrantedConnectionsPanel } =
  await import("../../modules/sandboxes/components/granted-connections-panel.js");
const { ConnectionRowCard } =
  await import("../../modules/connections/components/connection-row-card.js");

const SLACK = {
  id: "conn-slack",
  ownerId: "me",
  name: "slack-account",
  templateId: "slack",
  category: "app",
  authKind: "oauth",
  status: "active",
  contributions: [],
  hosts: [],
  accountLabel: "Tomas (apoco)",
  toolAccess: {
    mode: "read-only",
    modes: ["allow-all", "read-only", "needs-approval"],
    defaultMode: "read-only",
    tools: [
      { name: "slack_read_channel", readOnly: true },
      { name: "slack_send_message", readOnly: false },
      { name: "slack_add_reaction", readOnly: false },
    ],
    listedAt: null,
    listError: null,
  },
} as ConnectionView;

const access = (
  read: ToolRule,
  write: ToolRule,
  overrides: Record<string, ToolRule> = {},
): GrantToolAccess => ({ read, write, overrides });

let host: HTMLDivElement;
let root: Root;

const byTestId = (id: string) =>
  document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

function render(node: ReactNode) {
  act(() => root.render(node));
}

beforeEach(() => {
  server.saved = [];
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("an Agent's Connections", () => {
  const panel = (toolAccess: GrantToolAccess | undefined, owner = true) =>
    createElement(GrantedConnectionsPanel, {
      groups: [
        {
          provider: { id: "slack", title: "Slack", iconSlug: "slack" },
          connections: [SLACK],
        },
      ] as never,
      granted: [SLACK],
      templateById: new Map(),
      onToggleGrant: () => {},
      onOpenCatalog: () => {},
      grants: new Map<string, GrantDetails>([
        [
          SLACK.id,
          {
            grantedAt: "2026-11-24T00:00:00Z",
            preferred: false,
            ...(toolAccess && { toolAccess }),
          },
        ],
      ]),
      ...(owner && {
        toolAccessFor: { id: "agent-standup", name: "Standup writer" },
      }),
    });

  // TEST_SCENARIO: the row keeps its account line and adds this Agent's access to it; a read only grant carries no mark and the connection-wide mode line is gone.
  it("says this Agent's access under the name", () => {
    render(panel(access("allow", "block")));
    expect(
      byTestId(`catalog-connection-account-${SLACK.id}`)!.textContent,
    ).toBe("Acts as Tomas (apoco) · Read only");
    expect(byTestId(`grant-writes-mark-${SLACK.id}`)).toBeNull();
    expect(byTestId(`catalog-narrow-${SLACK.id}`)).toBeNull();
  });

  // TEST_SCENARIO: a grant that lets a tool that does not read run without asking is marked on the row.
  it("marks a grant that writes without asking", () => {
    render(panel(access("allow", "ask", { slack_add_reaction: "allow" })));
    expect(byTestId(`grant-writes-mark-${SLACK.id}`)!.textContent).toBe(
      "Writes without asking",
    );
    expect(byTestId(`connection-scope-${SLACK.id}`)!.textContent).toBe(
      "Asks before 1 tool · 1 writes without asking",
    );
  });

  // TEST_SCENARIO: Tool access on the row opens the dialog for this Agent, and its save names this Agent and this connection only.
  it("opens Tool access for this Agent", async () => {
    render(panel(access("allow", "block")));
    act(() => byTestId(`grant-tool-access-${SLACK.id}`)!.click());
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain(
      "slack-accountTool access",
    );
    act(() => byTestId("tool-access-ask-before-changes")!.click());
    await act(async () => byTestId("grant-tool-access-submit")!.click());
    expect(server.saved).toEqual([
      {
        agentId: "agent-standup",
        connectionId: SLACK.id,
        access: access("allow", "ask"),
      },
    ]);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  // TEST_SCENARIO: a viewer who may not set tool access sees the access line but no Tool access, and a grant with no tool access of its own, as for a connection the gateway does not read, shows none.
  it("shows Tool access only where it can be set", () => {
    render(panel(access("allow", "block"), false));
    expect(byTestId(`connection-scope-${SLACK.id}`)!.textContent).toBe(
      "Read only",
    );
    expect(byTestId(`grant-tool-access-${SLACK.id}`)).toBeNull();

    render(panel(undefined));
    expect(byTestId(`connection-scope-${SLACK.id}`)).toBeNull();
    expect(byTestId(`grant-tool-access-${SLACK.id}`)).toBeNull();
  });
});

describe("a connection's row on the Connections page", () => {
  const NAMES = [
    "Researcher",
    "Standup writer",
    "Release notes",
    "Inbox triage",
    "Docs gardener",
    "Support digest",
    "Changelog writer",
    "Meeting prep",
    "Recruiting helper",
    "Bug sorter",
    "Sales brief",
    "On-call buddy",
  ];
  const writers = new Set(["Inbox triage", "Bug sorter"]);
  const askers = new Set(["Standup writer", "Support digest"]);
  const holders: ConnectionHolder[] = NAMES.map((name, i) => ({
    id: `agent-${i}`,
    name,
    toolAccess: access(
      "allow",
      writers.has(name) ? "allow" : askers.has(name) ? "ask" : "block",
    ),
  }));

  const row = (connection: ConnectionView = SLACK) =>
    createElement(ConnectionRowCard, {
      connection,
      template: undefined,
      usedBy: holders,
      maintenance: { onReauthenticate: () => {} },
    });

  const agentLines = () =>
    [
      ...byTestId(`connection-used-by-${SLACK.id}-agents`)!.querySelectorAll(
        "li",
      ),
    ].map((li) => li.firstElementChild!.textContent);

  // TEST_SCENARIO: the row is the account only: no mode in the line, no connection-wide Tool access, and the Agents are behind "Used by", with a mark that counts the ones that write without asking.
  it("drops the connection-wide mode and counts the Agents that write", () => {
    render(
      row({
        ...SLACK,
        toolAccess: { ...SLACK.toolAccess!, mode: "allow-all" },
      }),
    );
    expect(
      byTestId(`catalog-connection-account-${SLACK.id}`)!.textContent,
    ).toBe("Acts as Tomas (apoco)");
    expect(byTestId(`catalog-narrow-${SLACK.id}`)).toBeNull();
    expect(byTestId(`connection-full-access-${SLACK.id}`)).toBeNull();
    expect(byTestId(`connection-writes-mark-${SLACK.id}`)!.textContent).toBe(
      "2 agents write without asking",
    );
    const toggle = byTestId(`connection-used-by-${SLACK.id}`)!;
    expect(toggle.textContent).toBe("Used by 12 agents");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(byTestId(`connection-used-by-${SLACK.id}-agents`)).toBeNull();
  });

  // TEST_SCENARIO: the list opens inside the row, the Agents that write without asking first and then the ones that ask, six at first, and "Show 6 more" shows all twelve.
  it("lists twelve Agents inside the row, riskiest first", () => {
    render(row());
    act(() => byTestId(`connection-used-by-${SLACK.id}`)!.click());
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(agentLines()).toEqual([
      "Inbox triage",
      "Bug sorter",
      "Standup writer",
      "Support digest",
      "Researcher",
      "Release notes",
    ]);
    expect(
      byTestId(`connection-agent-${SLACK.id}-agent-3-access`)!.textContent,
    ).toBe("Allows everything");
    expect(
      byTestId(`connection-agent-${SLACK.id}-agent-1-access`)!.textContent,
    ).toBe("Asks before writing");

    const more = byTestId(`connection-used-by-${SLACK.id}-more`)!;
    expect(more.textContent).toBe("Show 6 more");
    act(() => more.click());
    expect(agentLines()).toHaveLength(12);
    expect(more.textContent).toBe("Show fewer");
  });

  // TEST_SCENARIO: each Agent's Tool access opens the dialog for that Agent, and its save changes that Agent's grant only.
  it("opens Tool access for one Agent of the list", async () => {
    render(row());
    act(() => byTestId(`connection-used-by-${SLACK.id}`)!.click());
    act(() =>
      byTestId(`connection-agent-${SLACK.id}-agent-1-tool-access`)!.click(),
    );
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain(
      "Tool access for Standup writer",
    );
    act(() => byTestId("tool-access-custom")!.click());
    act(() => {
      const select = byTestId(
        "tool-rule-slack_add_reaction-rule",
      ) as HTMLSelectElement;
      select.value = "block";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => byTestId("grant-tool-access-submit")!.click());
    expect(server.saved).toEqual([
      {
        agentId: "agent-1",
        connectionId: SLACK.id,
        access: access("allow", "ask", { slack_add_reaction: "block" }),
      },
    ]);
  });

  // TEST_SCENARIO: one Agent of the list is a sub-agent. Its line says its access like any other, and its Tool access is off, with where to change it; the next Agent's still opens.
  it("switches Tool access off for a sub-agent of the list", () => {
    render(
      createElement(ConnectionRowCard, {
        connection: SLACK,
        template: undefined,
        usedBy: [
          { ...holders[0]!, subAgent: true },
          { ...holders[1]!, toolAccess: access("allow", "block") },
        ],
      }),
    );
    act(() => byTestId(`connection-used-by-${SLACK.id}`)!.click());
    const held = byTestId(
      `connection-agent-${SLACK.id}-agent-0-tool-access`,
    ) as HTMLButtonElement;
    expect(
      byTestId(`connection-agent-${SLACK.id}-agent-0-access`)!.textContent,
    ).toBe("Read only");
    expect(held.disabled).toBe(true);
    expect(held.title).toBe(
      "Held as its parent holds it. Change it on its parent.",
    );
    const own = byTestId(
      `connection-agent-${SLACK.id}-agent-1-tool-access`,
    ) as HTMLButtonElement;
    expect(own.disabled).toBe(false);
    expect(own.title).toBe("");
  });

  // TEST_SCENARIO: the tool list failed to load and the owner allowed slack_send_message for one Agent from the CLI; that Agent's line warns and the row counts it, since the gateway lets the post through.
  it("counts a tool rule the tool list does not name", () => {
    const unread = {
      ...SLACK,
      toolAccess: { ...SLACK.toolAccess!, tools: null },
    } as ConnectionView;
    render(
      createElement(ConnectionRowCard, {
        connection: unread,
        template: undefined,
        usedBy: [
          {
            id: "agent-0",
            name: "Researcher",
            toolAccess: access("allow", "block", {
              slack_send_message: "allow",
            }),
          },
          {
            id: "agent-1",
            name: "Standup writer",
            toolAccess: access("allow", "block"),
          },
        ],
      }),
    );
    expect(byTestId(`connection-writes-mark-${SLACK.id}`)!.textContent).toBe(
      "1 agent writes without asking",
    );
    act(() => byTestId(`connection-used-by-${SLACK.id}`)!.click());
    const researcher = byTestId(`connection-agent-${SLACK.id}-agent-0-access`)!;
    expect(researcher.textContent).toBe(
      "Read only, except 1 writes without asking",
    );
    expect(researcher.dataset.tone).toBe("writes");
    expect(
      byTestId(`connection-agent-${SLACK.id}-agent-1-access`)!.textContent,
    ).toBe("Read only");
  });
});

describe("an Agent's platform connection", () => {
  const DAM = {
    ...SLACK,
    id: "conn-dam",
    name: "platform",
    templateId: "dam",
    authKind: "header",
    accountLabel: undefined,
    toolAccess: undefined,
  } as unknown as ConnectionView;

  const panel = (
    actsAsItself: boolean,
    owner = true,
    scope: GrantScope = {
      ...platformOwnScope(),
      switches: [...ALL_KEY_SWITCH_IDS],
    },
  ) =>
    createElement(GrantedConnectionsPanel, {
      groups: [
        {
          provider: { id: "dam", title: "Platform", iconSlug: "dam" },
          connections: [DAM],
        },
      ] as never,
      granted: [DAM],
      templateById: new Map(),
      onToggleGrant: () => {},
      onOpenCatalog: () => {},
      grants: new Map<string, GrantDetails>([
        [
          DAM.id,
          {
            grantedAt: "2026-11-28T00:00:00Z",
            preferred: false,
            ...(actsAsItself && { scope }),
          },
        ],
      ]),
      ...(owner && {
        toolAccessFor: { id: "agent-standup", name: "Standup writer" },
      }),
    });

  // TEST_SCENARIO: a grant with no scope of its own reaches the platform with the owner's key, so the row says it acts as the owner, in the warning colour. The owner gets no button on the row: the app does not change how an Agent acts.
  it("says it acts as you, with no button to change it", () => {
    render(panel(false));
    const line = byTestId(`catalog-connection-account-${DAM.id}`)!;
    expect(line.textContent).toMatch(/^Acts as you on /);
    expect(line.className).toContain("text-warning-fg");
    expect(byTestId(`grant-scope-${DAM.id}`)).toBeNull();
    expect(byTestId(`grant-tool-access-${DAM.id}`)).toBeNull();
  });

  // TEST_SCENARIO: with its own scope the Agent reaches the platform with its own key, so the row says it acts as itself and drops the warning colour. Its owner gets Change, which switches what that key may do.
  it("says it acts as itself, and lets its owner change what its key may do", () => {
    render(panel(true));
    const line = byTestId(`catalog-connection-account-${DAM.id}`)!;
    expect(line.textContent).toMatch(/^Acts as itself on [^·]+$/);
    expect(line.className).not.toContain("text-warning-fg");
    expect(byTestId(`grant-scope-${DAM.id}`)!.textContent).toBe("Change");
  });

  const switchOf = (id: string) =>
    byTestId(`platform-key-switch-${id}`)!.querySelector<HTMLButtonElement>(
      '[role="switch"]',
    )!;

  const only = (...ids: string[]): GrantScope => ({
    ...platformOwnScope(),
    switches: ALL_KEY_SWITCH_IDS.filter((id) => !ids.includes(id)),
  });

  // TEST_SCENARIO: the Agent is a sub-agent. It holds Slack as its parent holds it, so its owner reads the access, which is its parent's, and gets no Tool access. It holds the platform connection with a key of its own, so that row alone keeps Change, and its save names the sub-agent.
  it("leaves the owner of a sub-agent Change on its platform connection only", async () => {
    render(
      createElement(GrantedConnectionsPanel, {
        groups: [
          {
            provider: { id: "slack", title: "Slack", iconSlug: "slack" },
            connections: [SLACK],
          },
          {
            provider: { id: "dam", title: "Platform", iconSlug: "dam" },
            connections: [DAM],
          },
        ] as never,
        granted: [SLACK, DAM],
        templateById: new Map(),
        onToggleGrant: () => {},
        onOpenCatalog: () => {},
        grants: new Map<string, GrantDetails>([
          [
            SLACK.id,
            {
              grantedAt: "2026-11-28T00:00:00Z",
              preferred: false,
              toolAccess: access("allow", "ask"),
            },
          ],
          [
            DAM.id,
            {
              grantedAt: "2026-11-28T00:00:00Z",
              preferred: false,
              scope: {
                ...platformOwnScope(),
                switches: [...ALL_KEY_SWITCH_IDS],
              },
            },
          ],
        ]),
        toolAccessFor: {
          id: "agent-standup",
          name: "Standup writer",
          subAgent: true,
        },
      }),
    );
    expect(byTestId(`connection-scope-${SLACK.id}`)!.textContent).toBe(
      "Asks before writing",
    );
    expect(byTestId(`grant-tool-access-${SLACK.id}`)).toBeNull();
    act(() => byTestId(`grant-scope-${DAM.id}`)!.click());
    act(() => switchOf("apps").click());
    await act(async () => byTestId("grant-platform-key-submit")!.click());
    expect(server.saved).toEqual([
      { agentId: "agent-standup", connectionId: DAM.id, scope: only("apps") },
    ]);
  });

  // TEST_SCENARIO: the issue's acceptance, in the app: Ada opens Change on builder's platform row, switches off managing its sub-agents' schedules and saves. The save sends the one list of switches still ticked, its own schedules among them.
  it("saves the switches still ticked", async () => {
    render(panel(true));
    act(() => byTestId(`grant-scope-${DAM.id}`)!.click());
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("Platform access");
    expect(dialog.textContent).toContain("platform · for Standup writer");
    expect(dialog.querySelectorAll('[role="switch"]')).toHaveLength(15);
    expect(byTestId("platform-key-group-itself-count")!.textContent).toBe(
      "7/7",
    );
    expect(byTestId("grant-platform-key-summary")!.textContent).toBe(
      "15 of 15 allowed",
    );
    expect(switchOf("sub-agent-schedules").getAttribute("aria-checked")).toBe(
      "true",
    );
    act(() => switchOf("sub-agent-schedules").click());
    await act(async () => byTestId("grant-platform-key-submit")!.click());
    expect(server.saved).toEqual([
      {
        agentId: "agent-standup",
        connectionId: DAM.id,
        scope: only("sub-agent-schedules"),
      },
    ]);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  // TEST_SCENARIO: a grant made before a switch existed does not list it, so the dialog shows it unticked, as one the owner did not grant, and ticking it adds it to the list.
  it("shows a switch the grant does not list unticked", async () => {
    render(panel(true, true, only("apps")));
    act(() => byTestId(`grant-scope-${DAM.id}`)!.click());
    expect(switchOf("apps").getAttribute("aria-checked")).toBe("false");
    act(() => switchOf("apps").click());
    await act(async () => byTestId("grant-platform-key-submit")!.click());
    expect(server.saved).toEqual([
      {
        agentId: "agent-standup",
        connectionId: DAM.id,
        scope: only(),
      },
    ]);
  });

  // TEST_SCENARIO: a new grant has every switch but "Create and delete sub-agents" and "Manage its Apps": the row says two are off, both show unticked, and the sub-agent switches show ticked but greyed out until sub-agents are turned on.
  it("shows a new grant with sub-agents and Apps off", () => {
    render(panel(true, true, platformOwnScope()));
    expect(
      byTestId(`catalog-connection-account-${DAM.id}`)!.textContent,
    ).toMatch(/· 2 of 15 permissions switched off$/);
    act(() => byTestId(`grant-scope-${DAM.id}`)!.click());
    for (const id of ["create-sub-agents", "apps"])
      expect(switchOf(id).getAttribute("aria-checked")).toBe("false");
    expect(byTestId("platform-key-group-itself-count")!.textContent).toBe(
      "5/7",
    );
    expect(byTestId("platform-key-group-subAgents-hint")).not.toBeNull();
    expect(byTestId("grant-platform-key-summary")!.textContent).toBe(
      "13 of 15 allowed",
    );
    expect(switchOf("schedules").getAttribute("aria-checked")).toBe("true");
    for (const s of KEY_SWITCHES.filter((s) => s.side === "subAgents")) {
      expect(switchOf(s.id).getAttribute("aria-checked")).toBe("true");
      expect(switchOf(s.id).disabled).toBe(true);
    }
  });

  // TEST_SCENARIO: a grant that leaves switches off says on its row how many; in the dialog the sub-agent switches are greyed out while "Create and delete sub-agents" is off.
  it("greys the sub-agent switches while the agent may not make sub-agents", () => {
    render(panel(true, true, only("skills", "apps")));
    expect(
      byTestId(`catalog-connection-account-${DAM.id}`)!.textContent,
    ).toMatch(/· 2 of 15 permissions switched off$/);
    act(() => byTestId(`grant-scope-${DAM.id}`)!.click());
    expect(switchOf("sub-agent-files").disabled).toBe(false);
    act(() => switchOf("create-sub-agents").click());
    for (const s of KEY_SWITCHES.filter((s) => s.side === "subAgents"))
      expect(switchOf(s.id).disabled).toBe(true);
    expect(switchOf("schedules").disabled).toBe(false);
  });

  // TEST_SCENARIO: the Connection is shown where no grant of this Agent is in view: on a card the Agent does not hold, or on the Connections page. The line says what an Agent that gets it does, acts as itself, in the normal colour; it does not say "Acts as you", which would read as if this Agent already did.
  it("says agents act as themselves where the Agent does not hold it", () => {
    render(createElement(ConnectionRowDetail, { connection: DAM }));
    const line = byTestId(`catalog-connection-account-${DAM.id}`)!;
    expect(line.textContent).toMatch(/^Agents act as themselves on /);
    expect(line.className).not.toContain("text-warning-fg");
  });

  // TEST_SCENARIO: in the catalog where an Agent's Connections are chosen, the platform Connection's row takes no line from this Agent's grant, so it keeps the line that holds for every Agent and never says how this one acts; another Connection's row keeps what its grant says.
  it("keeps how this Agent acts out of the catalog", () => {
    const scope = catalogRowScope(() => ({ actsAsItself: false }))!;
    expect(scope(DAM)).toBeUndefined();
    expect(scope(SLACK)).toEqual({ actsAsItself: false });
    expect(catalogRowScope(undefined)).toBeUndefined();
  });

  // TEST_SCENARIO: a viewer who is not the owner reads the same line as the owner, with no button either.
  it("shows the same line to a viewer who is not the owner", () => {
    render(panel(true, false));
    expect(
      byTestId(`catalog-connection-account-${DAM.id}`)!.textContent,
    ).toMatch(/^Acts as itself on /);
    expect(byTestId(`grant-scope-${DAM.id}`)).toBeNull();
  });
});
