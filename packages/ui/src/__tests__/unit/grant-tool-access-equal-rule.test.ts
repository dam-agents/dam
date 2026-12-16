// @vitest-environment happy-dom
// TEST_OVERVIEW: The Tool access dialog keeps a mode the owner chooses on a tool as that tool's own rule, also when it equals its group's: the owner's Block on a tool whose group is blocked is saved, also by one click on the Block the row already shows, and the same on an operation. A rule equal to its group that the grant already stores, as the CLI keeps one, stays when the owner changes another row.
import type { ConnectionView, GrantToolAccess, ToolRule } from "api-server-api";
import { shippedToolOperationsWith } from "api-server-api";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

const server = vi.hoisted(() => ({ saved: [] as unknown[] }));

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
    mutate: () => {},
  }),
}));

const { GrantToolAccessDialog } =
  await import("../../modules/connections/components/grant-tool-access-dialog.js");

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
      { name: "slack_read_channel", readOnly: true },
      { name: "slack_send_message", readOnly: false },
      { name: "slack_add_reaction", readOnly: false },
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

const byTestId = (id: string) =>
  document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

const saveOffered = () =>
  !byTestId("grant-tool-access-submit")!.hasAttribute("disabled");

const GITHUB = {
  ...SLACK,
  id: "conn-github",
  name: "github",
  toolAccess: {
    ...SLACK.toolAccess!,
    tools: [{ name: "issue_write", readOnly: false }],
  },
} as ConnectionView;

function open(access: GrantToolAccess, connection: ConnectionView = SLACK) {
  act(() =>
    root.render(
      createElement(GrantToolAccessDialog, {
        agent: { id: "agent-standup", name: "Standup writer" },
        connection,
        access,
        onClose: () => {},
      }),
    ),
  );
}

function pick(control: string, rule: ToolRule) {
  act(() => byTestId(`${control}-${rule}`)!.click());
}

function save() {
  return act(async () => byTestId("grant-tool-access-submit")!.click());
}

const savedAccess = (
  overrides: GrantToolAccess["overrides"],
  more: Partial<GrantToolAccess> = {},
  connectionId = "conn-slack",
  startedFrom: GrantToolAccess = READ_ONLY,
) => ({
  agentId: "agent-standup",
  connectionId,
  access: { ...READ_ONLY, overrides, ...more },
  startedFrom,
});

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

describe("a tool's own rule equal to its group's", () => {
  // TEST_SCENARIO: the tools that post or change are blocked, so slack_send_message shows Block; the owner clicks Allow on it and then Block: the row keeps Block as its own rule, so Save is offered and sends it.
  it("saves a Block the owner chooses on a blocked group's tool", async () => {
    open(READ_ONLY);
    pick("tool-rule-slack_send_message-rule", "allow");
    pick("tool-rule-slack_send_message-rule", "block");
    expect(saveOffered()).toBe(true);
    await save();
    expect(server.saved).toEqual([
      savedAccess({ slack_send_message: "block" }),
    ]);
  });

  // TEST_SCENARIO: the tools that post or change are blocked and slack_send_message has no rule of its own, so its control shows Block; one click on that Block makes it the tool's own rule, so Save is offered and sends it.
  it("makes the shown mode a tool's own rule on one click", async () => {
    open(READ_ONLY);
    pick("tool-rule-slack_send_message-rule", "block");
    expect(saveOffered()).toBe(true);
    await save();
    expect(server.saved).toEqual([
      savedAccess({ slack_send_message: "block" }),
    ]);
  });

  // TEST_SCENARIO: issue_write follows its blocked group, and its close operation follows the tool, so close's control shows Block; one click on that Block makes it the operation's own rule, and Save sends it.
  it("makes the shown mode an operation's own rule on one click", async () => {
    open(READ_ONLY, GITHUB);
    act(() => byTestId("tool-rule-issue_write-operations-toggle")!.click());
    pick("tool-operation-issue_write-close-rule", "block");
    expect(saveOffered()).toBe(true);
    await save();
    expect(server.saved).toEqual([
      savedAccess(
        {},
        { operations: { issue_write: { close: "block" } } },
        "conn-github",
      ),
    ]);
  });

  // TEST_SCENARIO: the grant stores Block on slack_send_message, equal to its group's, as the CLI keeps it; the owner allows slack_add_reaction in the dialog and saves: both rules are sent.
  it("keeps a stored rule equal to its group when another row changes", async () => {
    const stored: GrantToolAccess = {
      ...READ_ONLY,
      overrides: { slack_send_message: "block" },
    };
    open(stored);
    pick("tool-rule-slack_add_reaction-rule", "allow");
    await save();
    expect(server.saved).toEqual([
      savedAccess(
        { slack_send_message: "block", slack_add_reaction: "allow" },
        {},
        "conn-slack",
        stored,
      ),
    ]);
  });
});
