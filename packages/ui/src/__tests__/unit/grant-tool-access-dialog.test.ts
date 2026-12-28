// @vitest-environment happy-dom
// TEST_OVERVIEW: The Tool access dialog for one Agent on one MCP connection, titled with the connection. It asks one choice: Read only, Ask before changes, Allow everything, or Custom. The first three reset every tool; Custom lists the tools, reads first, each with Allow, Ask or Block. It opens on Custom when any tool has another rule than its preset, also a tool the tool list does not name. A Restricted Agent cannot pick Allow everything. Save sends the Agent's whole access for that one grant. The menu reads the tool list again.
import type { ConnectionView, GrantToolAccess, ToolRule } from "api-server-api";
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
vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children: ReactNode }) => children,
  DropdownMenuTrigger: ({ children }: { children: ReactNode }) => children,
  DropdownMenuContent: ({ children }: { children: ReactNode }) => children,
  DropdownMenuItem: ({
    onSelect,
    children,
    ...rest
  }: {
    onSelect: () => void;
    children: ReactNode;
  }) => createElement("button", { ...rest, onClick: onSelect }, children),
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

function open(
  access: GrantToolAccess,
  {
    connection = SLACK,
    restricted = false,
  }: { connection?: ConnectionView; restricted?: boolean } = {},
) {
  act(() =>
    root.render(
      createElement(GrantToolAccessDialog, {
        agent: { id: "agent-standup", name: "Standup writer", restricted },
        connection,
        access,
        onClose: () => closed++,
      }),
    ),
  );
}

function choose(choice: string) {
  act(() => byTestId(`tool-access-${choice}`)!.click());
}

function chosen(): string[] {
  return [
    ...document.querySelectorAll('[role="radio"][aria-checked="true"]'),
  ].map((radio) => radio.getAttribute("aria-label")!);
}

const ruleSelect = (tool: string) =>
  byTestId(`tool-rule-${tool}-rule`) as HTMLSelectElement;

function pick(tool: string, rule: ToolRule) {
  act(() => {
    const select = ruleSelect(tool);
    select.value = rule;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

const savedAccess = () =>
  (server.saved as { access: GrantToolAccess }[]).map((s) => s.access);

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
  // TEST_SCENARIO: an owner who only wants a default sees the four choices and no tool; nothing changed yet, so Save waits.
  it("opens on the preset the access matches, without the tools", () => {
    open(READ_ONLY);
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.querySelector("h2")!.textContent).toBe("slack-account");
    expect(chosen()).toEqual(["Read only"]);
    expect(byTestId("tool-group-write")).toBeNull();
    expect(byTestId("grant-tool-access-submit")!.hasAttribute("disabled")).toBe(
      true,
    );
  });

  // TEST_SCENARIO: one tool set apart opens the dialog on Custom with the tools in their groups; picking a preset then drops that tool's own rule, and Save sends the Agent's whole access.
  it("opens on Custom for a tool set apart, and a preset resets it", async () => {
    open({
      read: "allow",
      write: "ask",
      overrides: { slack_create_canvas: "block" },
    });
    expect(chosen()).toEqual(["Custom"]);
    expect(byTestId("tool-group-read")!.textContent).toContain(
      "slack_read_channel",
    );
    expect(ruleSelect("slack_create_canvas").value).toBe("block");
    expect(ruleSelect("slack_send_message").value).toBe("ask");

    choose("allow-everything");
    expect(byTestId("tool-group-write")).toBeNull();
    await save();
    expect(server.saved).toEqual([
      {
        agentId: "agent-standup",
        connectionId: "conn-slack",
        access: { read: "allow", write: "allow", overrides: {} },
      },
    ]);
    expect(closed).toBe(1);
  });

  // TEST_SCENARIO: Custom starts from the preset that was picked, and stays open while a tool goes back to the preset's rule, so the list does not close under the pointer.
  it("sets single tools under Custom", async () => {
    open(READ_ONLY);
    choose("custom");
    pick("slack_add_reaction", "allow");
    pick("slack_add_reaction", "block");
    expect(chosen()).toEqual(["Custom"]);
    pick("slack_send_message", "ask");
    await save();
    expect(savedAccess()).toEqual([
      { ...READ_ONLY, overrides: { slack_send_message: "ask" } },
    ]);
  });

  // TEST_SCENARIO: the tools of a Restricted Agent that post or change always ask, so it can pick neither Allow everything nor Allow for such a tool.
  it("offers a restricted agent no allow for a change", () => {
    open({ read: "allow", write: "ask", overrides: {} }, { restricted: true });
    expect(byTestId("tool-access-allow-everything")!).toHaveProperty(
      "disabled",
      true,
    );
    choose("custom");
    const rules = (tool: string) =>
      [...ruleSelect(tool).options].map((option) => option.value);
    expect(rules("slack_send_message")).toEqual(["ask", "block"]);
    expect(rules("slack_read_channel")).toEqual(["allow", "ask", "block"]);
  });

  // TEST_SCENARIO: the menu's Refresh reads the connection's tool list again.
  it("refreshes the tool list", () => {
    open(READ_ONLY);
    act(() => byTestId("tool-access-refresh")!.click());
    expect(server.refreshed).toEqual([{ id: "conn-slack" }]);
  });

  // TEST_SCENARIO: the tool list failed to load and the owner allowed slack_send_message from the CLI; the gateway lets the post through, so the dialog opens on Custom with that tool marked. Set back to its group's rule, the tool keeps its row until the dialog closes.
  it("shows a tool rule the tool list does not name", async () => {
    const unread = {
      ...SLACK,
      toolAccess: { ...SLACK.toolAccess!, tools: null, listedAt: null },
    } as ConnectionView;
    open(
      { ...READ_ONLY, overrides: { slack_send_message: "allow" } },
      { connection: unread },
    );
    expect(chosen()).toEqual(["Custom"]);
    expect(byTestId("tool-rule-slack_send_message-unlisted")).not.toBeNull();
    expect(ruleSelect("slack_send_message").value).toBe("allow");

    pick("slack_send_message", "block");
    expect(ruleSelect("slack_send_message").value).toBe("block");
    await save();
    expect(savedAccess()).toEqual([READ_ONLY]);
  });
});
