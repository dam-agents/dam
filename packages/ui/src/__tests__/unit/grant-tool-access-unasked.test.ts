// @vitest-environment happy-dom
// TEST_OVERVIEW: which rows of an Agent's Tool access dialog warn "Can change things without asking": a tool or an operation that does not only read and is allowed, by its own rule or by a Default that follows Allow. The Default of the tools that post or change, set to Allow, warns "Tools without their own rule can change things without asking". A read tool, and a rule that asks or blocks, never warns.
import type { ConnectionView, GrantToolAccess, ToolRule } from "api-server-api";
import { shippedToolOperationsWith } from "api-server-api";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

const server = vi.hoisted(() => ({
  saved: [] as unknown[],
}));

vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../../auth.js", () => ({
  getUser: () => ({ profile: { sub: "owner-sub" } }),
}));
vi.mock("../../modules/company-policy/api/agent-rules.js", () => ({
  useCompanyRulesForAgent: () => ({ data: undefined }),
}));
vi.mock("../../modules/agent-policy/api/agent-rules.js", () => ({
  useAgentPolicyRulesForConnection: () => ({ data: undefined }),
}));
vi.mock("../../modules/connections/api/mutations.js", () => ({
  useSetGrantToolAccess: () => ({
    isPending: false,
    error: null,
    mutateAsync: async (input: unknown) => {
      server.saved.push(input);
    },
  }),
  useRefreshConnectionTools: () => ({
    isPending: false,
    error: null,
    data: undefined,
    mutate: () => {},
  }),
  useResetToolAnswer: () => ({
    isPending: false,
    error: null,
    mutate: () => {},
  }),
}));

const { GrantToolAccessDialog } =
  await import("../../modules/connections/components/grant-tool-access-dialog.js");

const GITHUB = {
  id: "conn-github",
  name: "github",
  templateId: "custom-mcp",
  authKind: "header",
  status: "active",
  toolAccess: {
    modes: ["allow-all", "read-only", "needs-approval"],
    defaultMode: "allow-all",
    operations: shippedToolOperationsWith().names,
    tools: [
      { name: "issue_read", readOnly: true },
      { name: "add_issue_comment", readOnly: false },
      { name: "issue_write", readOnly: false },
      { name: "new_tool", readOnly: false },
    ],
    listedAt: new Date().toISOString(),
    listError: null,
  },
} as unknown as ConnectionView;

const ACCESS: GrantToolAccess = {
  read: "allow",
  write: "allow",
  overrides: { add_issue_comment: "ask", new_tool: "block" },
  operations: { issue_write: { close: "block" } },
};

let host: HTMLDivElement;
let root: Root;

const byTestId = (id: string) =>
  document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

function pick(control: string, rule: ToolRule | "default") {
  act(() => byTestId(`${control}-${rule}`)!.click());
}

function open(access: GrantToolAccess = ACCESS) {
  act(() =>
    root.render(
      createElement(GrantToolAccessDialog, {
        agent: { id: "agent-triage", name: "Triage" },
        connection: GITHUB,
        access,
        onClose: () => {},
      }),
    ),
  );
  act(() => byTestId("tool-group-read-toggle")!.click());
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

describe("the warning on rows that change things without asking", () => {
  // TEST_SCENARIO: every other tool is allowed. issue_write, with no rule of its own, follows that Allow and warns, and so do its reopen operation, which follows the tool, and the label operation; the Default of the tools that post or change warns too, after its control. The close operation (blocked), add_issue_comment (asks), new_tool (blocked) and the read tool issue_read (allowed, but it only reads) do not.
  it("warns on allowed write rows, Default ones included", () => {
    open();
    const warned = byTestId("tool-rule-issue_write-unasked")!;
    expect(warned.tagName).toBe("BUTTON");
    expect(warned.getAttribute("aria-label")).toBe(
      "Can change things without asking",
    );
    expect(
      byTestId("tool-rule-issue_write-rule-default")!.getAttribute(
        "aria-checked",
      ),
    ).toBe("true");
    for (const id of [
      "tool-operation-issue_write-reopen-unasked",
      "tool-operation-issue_write-label-unasked",
    ])
      expect(byTestId(id)).not.toBeNull();
    expect(
      byTestId("tool-group-write-rule")!.compareDocumentPosition(
        byTestId("tool-group-write-unasked")!,
      ) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      byTestId("tool-group-write-unasked")!.getAttribute("aria-label"),
    ).toBe("Tools without their own rule can change things without asking");
    for (const id of [
      "tool-operation-issue_write-close-unasked",
      "tool-rule-add_issue_comment-unasked",
      "tool-rule-new_tool-unasked",
      "tool-rule-issue_read-unasked",
      "tool-group-read-unasked",
    ])
      expect(byTestId(id)).toBeNull();
  });

  // TEST_SCENARIO: the owner sets the Default of the tools that post or change to Ask once: the rows that followed it stop warning, and so does the group; giving add_issue_comment its own Allow makes it warn.
  it("follows the rules as they change", () => {
    open();
    pick("tool-group-write-rule", "ask_once");
    for (const id of [
      "tool-group-write-unasked",
      "tool-rule-issue_write-unasked",
      "tool-operation-issue_write-reopen-unasked",
      "tool-operation-issue_write-label-unasked",
    ])
      expect(byTestId(id)).toBeNull();
    pick("tool-rule-add_issue_comment-rule", "allow");
    expect(byTestId("tool-rule-add_issue_comment-unasked")).not.toBeNull();
  });
});
