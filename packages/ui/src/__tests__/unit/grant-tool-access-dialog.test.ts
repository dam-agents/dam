// @vitest-environment happy-dom
// TEST_OVERVIEW: The Tool access dialog for one Agent on one MCP connection. Its subtitle names the connection and the Agent. It shows two groups, "Tools that read" and "Tools that post or change", each with an Allow / Ask always / Ask once / Block control and a count; a group opens to its tools, each with the same control, and a tool that differs from its group has its own rule; a tool or an operation with none has its fifth choice, "Default (<the rule it follows>)", selected, and choosing it removes its own rule, and a group counts how many of its tools have their own rule. A group's control is the default for its tools without their own rule: captioned "Default", "for tools without their own rule, such as tools the server adds later", and named "Default for tools that read" or "Default for tools that post or change". One line says a tool the server adds later follows the second group. Save sends the Agent's whole access for that one grant, and the saved access shows again when the dialog opens on it. A tool with its own rule that the tool list does not name shows in the second group too, marked as not in the tool list, with its control, whose Default takes the rule away, because the gateway applies its rule. No row warns that it runs without asking, and the dialog has no summary. A tool that does several things through its arguments expands into its operations, each with the same control and its own rule as an exception.
import type { ConnectionView, GrantToolAccess, ToolRule } from "api-server-api";
import { shippedToolOperationsWith } from "api-server-api";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

const server = vi.hoisted(() => ({
  saved: [] as unknown[],
  refreshed: [] as unknown[],
}));

vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../../modules/company-policy/api/agent-rules.js", () => ({
  useCompanyRulesForAgent: () => ({ data: undefined }),
}));
vi.mock("../../modules/agent-policy/api/agent-rules.js", () => ({
  useAgentPolicyRulesForConnection: () => ({ data: undefined }),
}));
vi.mock("../../modules/connections/api/mutations.js", () => ({
  useResetToolAnswer: () => ({
    isPending: false,
    error: null,
    mutate: () => {},
  }),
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
    mutate: (vars: unknown) => server.refreshed.push(vars),
  }),
}));

const { GrantToolAccessDialog } =
  await import("../../modules/connections/components/grant-tool-access-dialog.js");

const READS = ["slack_search_public", "slack_read_channel"];
const WRITES = [
  "slack_send_message",
  "slack_add_reaction",
  "slack_create_canvas",
];

const SLACK = {
  id: "conn-slack",
  name: "slack-account",
  templateId: "slack",
  authKind: "oauth",
  status: "active",
  toolAccess: {
    mode: "read-only",
    modes: ["allow-all", "read-only", "needs-approval"],
    defaultMode: "read-only",
    operations: shippedToolOperationsWith().names,
    tools: [
      ...READS.map((name) => ({ name, readOnly: true })),
      ...WRITES.map((name) => ({ name, readOnly: false })),
    ],
    listedAt: new Date().toISOString(),
    listError: null,
  },
} as unknown as ConnectionView;

const READ_ONLY: GrantToolAccess = {
  read: "allow",
  write: "block",
  overrides: {},
};

let host: HTMLDivElement;
let root: Root;
let closed: number;

const byTestId = (id: string) =>
  document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

function open(access: GrantToolAccess, connection: ConnectionView = SLACK) {
  act(() =>
    root.render(
      createElement(GrantToolAccessDialog, {
        agent: { id: "agent-standup", name: "Standup writer" },
        connection,
        access,
        onClose: () => closed++,
      }),
    ),
  );
}

function pick(control: string, rule: ToolRule | "default") {
  act(() => byTestId(`${control}-${rule}`)!.click());
}

function save() {
  return act(async () => byTestId("grant-tool-access-submit")!.click());
}

beforeEach(() => {
  server.saved = [];
  server.refreshed = [];
  closed = 0;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("the Tool access dialog", () => {
  // TEST_SCENARIO: the dialog is about one Agent on one connection, so its subtitle names both; the two groups carry their counts, the tools that post or change open at once, and the line about tools added later names that group.
  it("opens for one Agent with the two groups", () => {
    open(READ_ONLY);
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("Tool access");
    expect(dialog.textContent).toContain("slack-account · for Standup writer");
    expect(byTestId("tool-group-read")!.textContent).toContain(
      "Tools that read2",
    );
    expect(byTestId("tool-group-write")!.textContent).toContain(
      "Tools that post or change3",
    );
    expect(byTestId("tool-rule-slack_read_channel")).toBeNull();
    expect(byTestId("tool-rule-slack_send_message")).not.toBeNull();
    expect(dialog.textContent).toContain(
      "A tool the server adds later follows “Tools that post or change”.",
    );
    expect(byTestId("grant-tool-access-summary")).toBeNull();
    expect(dialog.textContent).toContain("Tools listed");
  });

  // TEST_SCENARIO: nothing changed yet, so Save waits; a group control changes the whole group at once, and the dialog has no summary.
  it("changes a whole group", () => {
    open(READ_ONLY);
    expect(byTestId("grant-tool-access-submit")!.hasAttribute("disabled")).toBe(
      true,
    );
    pick("tool-group-write-rule", "ask");
    const followed = byTestId("tool-rule-slack_send_message-rule-default")!;
    expect(followed.getAttribute("aria-checked")).toBe("true");
    expect(followed.textContent).toBe("Default (Ask always)");
    expect(byTestId("grant-tool-access-submit")!.hasAttribute("disabled")).toBe(
      false,
    );
  });

  // TEST_SCENARIO: one tool set apart from its group has its own rule, with no "exception" badge and no Reset; the closed group counts it, and choosing Default makes it follow its group again.
  it("sets one tool as an exception", () => {
    open(READ_ONLY);
    pick("tool-rule-slack_add_reaction-rule", "allow");
    const row = byTestId("tool-rule-slack_add_reaction")!;
    expect(row.dataset.exception).toBe("true");
    expect(row.textContent).not.toContain("exception");
    expect(
      byTestId("tool-rule-slack_add_reaction-rule-default")!.getAttribute(
        "aria-checked",
      ),
    ).toBe("false");
    expect(byTestId("tool-rule-slack_add_reaction-reset")).toBeNull();
    expect(byTestId("tool-rule-slack_add_reaction-unasked")).toBeNull();

    act(() => byTestId("tool-group-write-toggle")!.click());
    expect(byTestId("tool-rule-slack_add_reaction")).toBeNull();
    expect(byTestId("tool-group-write-exceptions")!.textContent).toBe(
      "1 of 3 has its own rule",
    );

    act(() => byTestId("tool-group-write-toggle")!.click());
    pick("tool-rule-slack_add_reaction-rule", "default");
    expect(byTestId("tool-rule-slack_add_reaction")!.dataset.exception).toBe(
      undefined,
    );
    expect(byTestId("tool-group-write-exceptions")).toBeNull();
  });

  // TEST_SCENARIO: Save sends this Agent's whole access for this one connection, a group rule and an exception together, and closes; opened again on what was saved, the dialog shows the same group rule and the same exception.
  it("saves a group rule and an exception, and shows them again", async () => {
    open(READ_ONLY);
    pick("tool-group-write-rule", "ask");
    pick("tool-rule-slack_create_canvas-rule", "block");
    await save();

    const saved = {
      read: "allow",
      write: "ask",
      overrides: { slack_create_canvas: "block" },
    } satisfies GrantToolAccess;
    expect(server.saved).toEqual([
      {
        agentId: "agent-standup",
        connectionId: "conn-slack",
        access: saved,
        startedFrom: READ_ONLY,
      },
    ]);
    expect(closed).toBe(1);

    act(() => root.unmount());
    root = createRoot(host);
    open(saved);
    expect(
      byTestId("tool-group-write-rule-ask")!.getAttribute("aria-checked"),
    ).toBe("true");
    expect(byTestId("tool-rule-slack_create_canvas")!.dataset.exception).toBe(
      "true",
    );
  });

  // TEST_SCENARIO: Refresh reads the connection's tool list again.
  it("refreshes the tool list", () => {
    open(READ_ONLY);
    act(() => byTestId("tool-access-refresh")!.click());
    expect(server.refreshed).toEqual([{ id: "conn-slack" }]);
  });

  // TEST_SCENARIO: the tool list failed to load and the owner allowed slack_send_message from the CLI; the dialog shows that tool under "Tools that post or change" as not in the tool list, and choosing Default takes the rule away.
  it("shows a tool rule the tool list does not name", async () => {
    const unread = {
      ...SLACK,
      toolAccess: { ...SLACK.toolAccess!, tools: null, listedAt: null },
    } as ConnectionView;
    open({ ...READ_ONLY, overrides: { slack_send_message: "allow" } }, unread);
    const row = byTestId("tool-rule-slack_send_message")!;
    expect(row.closest('[data-testid="tool-group-write"]')).not.toBeNull();
    expect(byTestId("tool-rule-slack_send_message-unlisted")!.textContent).toBe(
      "not in the tool list",
    );
    expect(byTestId("tool-group-write")!.textContent).toContain(
      "Tools that post or change1",
    );
    expect(
      byTestId("tool-rule-slack_send_message-rule-allow")!.getAttribute(
        "aria-checked",
      ),
    ).toBe("true");

    expect(byTestId("tool-rule-slack_send_message-unasked")).toBeNull();
    pick("tool-rule-slack_send_message-rule", "default");
    expect(byTestId("tool-rule-slack_send_message")).toBeNull();
    await save();
    expect(server.saved).toEqual([
      {
        agentId: "agent-standup",
        connectionId: "conn-slack",
        access: READ_ONLY,
        startedFrom: {
          ...READ_ONLY,
          overrides: { slack_send_message: "allow" },
        },
      },
    ]);
  });

  // TEST_SCENARIO: GitHub's issue_write does several things through its arguments, so its row expands into close, reopen, assign, label, edit and create, each with the same control as a tool, Default (its tool's rule) selected. An operation follows its tool until it gets its own rule, which it keeps also when its tool comes to equal it, and which the closed group counts as a tool with its own rule; Save sends the rule of that operation alone, and the dialog opened on it shows the operations at once.
  it("expands a tool into its operations, each with its own mode", async () => {
    const github = {
      ...SLACK,
      id: "conn-github",
      name: "github",
      toolAccess: {
        ...SLACK.toolAccess!,
        tools: [
          { name: "issue_read", readOnly: true },
          { name: "issue_write", readOnly: false },
        ],
      },
    } as ConnectionView;
    const asking: GrantToolAccess = {
      read: "allow",
      write: "ask",
      overrides: {},
    };
    open(asking, github);
    expect(byTestId("tool-rule-issue_write-operations")).toBeNull();
    expect(byTestId("tool-rule-issue_read-operations-toggle")).toBeNull();
    act(() => byTestId("tool-rule-issue_write-operations-toggle")!.click());
    const operations = byTestId("tool-rule-issue_write-operations")!;
    expect(
      [...operations.querySelectorAll("li")].map((li) =>
        li.dataset.testid?.replace("tool-operation-issue_write-", ""),
      ),
    ).toEqual(["close", "reopen", "assign", "label", "edit", "create"]);
    for (const operation of ["close", "label"]) {
      const followed = byTestId(
        `tool-operation-issue_write-${operation}-rule-default`,
      )!;
      expect(followed.getAttribute("aria-checked")).toBe("true");
      expect(followed.textContent).toBe("Default (Ask always)");
    }

    pick("tool-operation-issue_write-close-rule", "block");
    pick("tool-operation-issue_write-label-rule", "allow");
    expect(
      byTestId("tool-operation-issue_write-close")!.dataset.exception,
    ).toBe("true");
    expect(byTestId("tool-operation-issue_write-edit")!.dataset.exception).toBe(
      undefined,
    );
    pick("tool-rule-issue_write-rule", "block");
    expect(
      byTestId("tool-operation-issue_write-close")!.dataset.exception,
    ).toBe("true");
    expect(
      byTestId("tool-operation-issue_write-label")!.dataset.exception,
    ).toBe("true");
    pick("tool-rule-issue_write-rule", "default");
    pick("tool-operation-issue_write-edit-rule", "block");
    pick("tool-operation-issue_write-edit-rule", "default");
    expect(byTestId("tool-operation-issue_write-edit")!.dataset.exception).toBe(
      undefined,
    );
    act(() => byTestId("tool-group-write-toggle")!.click());
    expect(byTestId("tool-group-write-exceptions")!.textContent).toBe(
      "1 of 1 has its own rule",
    );
    await save();
    const saved = {
      read: "allow",
      write: "ask",
      overrides: {},
      operations: { issue_write: { close: "block", label: "allow" } },
    } satisfies GrantToolAccess;
    expect(server.saved).toEqual([
      {
        agentId: "agent-standup",
        connectionId: "conn-github",
        access: saved,
        startedFrom: asking,
      },
    ]);

    act(() => root.unmount());
    root = createRoot(host);
    open(saved, github);
    expect(
      byTestId("tool-operation-issue_write-close-rule-block")!.getAttribute(
        "aria-checked",
      ),
    ).toBe("true");
    expect(
      byTestId("tool-operation-issue_write-reopen-rule-default")!.getAttribute(
        "aria-checked",
      ),
    ).toBe("true");
    expect(byTestId("grant-tool-access-submit")!.hasAttribute("disabled")).toBe(
      true,
    );
  });

  // TEST_SCENARIO: each group's control says it is the default for the tools without their own rule: a visible "Default" caption with its secondary line, and an accessible name that includes it; no "Set by" line shows under a group.
  it("captions each group's control", () => {
    open(READ_ONLY);
    for (const [group, title] of [
      ["read", "tools that read"],
      ["write", "tools that post or change"],
    ] as const) {
      expect(byTestId(`tool-group-${group}-rule-caption`)!.textContent).toBe(
        "Default",
      );
      expect(byTestId(`tool-group-${group}-rule-hint`)!.textContent).toBe(
        "for tools without their own rule, such as tools the server adds later",
      );
      expect(
        byTestId(`tool-group-${group}-rule`)!.getAttribute("aria-label"),
      ).toBe(`Default for ${title}`);
    }
    expect(document.body.textContent).not.toContain("Set by");
  });

  // TEST_SCENARIO: the tools that post or change are blocked by default, and the owner clicks Block on slack_send_message too: the row now has Block as its own rule, so Save is offered and stores it; choosing Default takes it away again.
  it("keeps a chosen mode equal to the Default as the row's own rule", async () => {
    open(READ_ONLY);
    pick("tool-rule-slack_send_message-rule", "block");
    expect(
      byTestId("tool-rule-slack_send_message-rule-block")!.getAttribute(
        "aria-checked",
      ),
    ).toBe("true");
    expect(byTestId("grant-tool-access-submit")!.hasAttribute("disabled")).toBe(
      false,
    );
    pick("tool-rule-slack_send_message-rule", "default");
    expect(byTestId("grant-tool-access-submit")!.hasAttribute("disabled")).toBe(
      true,
    );
    pick("tool-rule-slack_send_message-rule", "block");
    await save();
    expect(server.saved).toEqual([
      {
        agentId: "agent-standup",
        connectionId: "conn-slack",
        access: { ...READ_ONLY, overrides: { slack_send_message: "block" } },
        startedFrom: READ_ONLY,
      },
    ]);
  });
});
