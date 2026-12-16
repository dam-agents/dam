// @vitest-environment happy-dom
// TEST_OVERVIEW: the Tool access dialog's save carries the access the dialog started from, so the server can refuse a save from a dialog older than the stored rules. When the save is refused, the dialog stays open and says why, and once the rules as they are now arrive it shows them, with the person's picks dropped, and a save from there carries that newer access.
import type { ConnectionView, GrantToolAccess, ToolRule } from "api-server-api";
import { shippedToolOperationsWith } from "api-server-api";
import { TRPCClientError } from "@trpc/client";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

const CHANGED =
  "The tool access changed since you opened it. Review it and save again.";

const server = vi.hoisted(() => ({
  saved: [] as unknown[],
  refuse: false,
  error: null as unknown,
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
    error: server.error,
    mutateAsync: async (input: unknown) => {
      server.saved.push(input);
      if (!server.refuse) return;
      const error = new TRPCClientError(CHANGED);
      Object.defineProperty(error, "data", { value: { code: "CONFLICT" } });
      server.error = error;
      throw error;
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
      { name: "new_tool", readOnly: false },
    ],
    listedAt: new Date().toISOString(),
    listError: null,
  },
} as unknown as ConnectionView;

const OPENED: GrantToolAccess = {
  read: "allow",
  write: "ask_once",
  overrides: { add_issue_comment: "allow" },
};
const NOW: GrantToolAccess = {
  read: "allow",
  write: "ask_once",
  overrides: { add_issue_comment: "block" },
};

let host: HTMLDivElement;
let root: Root;

const byTestId = (id: string) =>
  document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

const checked = (id: string) =>
  byTestId(id)!.querySelector<HTMLElement>('[data-state="checked"]')!.dataset
    .testid;

function pick(control: string, rule: ToolRule | "default") {
  act(() => byTestId(`${control}-${rule}`)!.click());
}

function render(access: GrantToolAccess) {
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
}

const save = () =>
  act(async () => byTestId("grant-tool-access-submit")!.click());

beforeEach(() => {
  server.saved = [];
  server.refuse = false;
  server.error = null;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("the access a save started from", () => {
  // TEST_SCENARIO: the owner opens the dialog with comments allowed and blocks new_tool. Save sends the new access and, beside it, the access the dialog opened with.
  it("sends the access the dialog opened with", async () => {
    render(OPENED);
    pick("tool-rule-new_tool-rule", "block");
    await save();
    expect(server.saved).toEqual([
      {
        agentId: "agent-triage",
        connectionId: "conn-github",
        access: {
          ...OPENED,
          overrides: { ...OPENED.overrides, new_tool: "block" },
        },
        startedFrom: OPENED,
      },
    ]);
  });

  // TEST_SCENARIO: while the dialog is open with comments allowed, the description is written again and blocks them. The owner blocks new_tool and saves; the server refuses. The dialog stays, says the access changed, and once the stored rules arrive shows comments blocked and new_tool back on its Default. Blocking new_tool again and saving sends the newer access as the one started from.
  it("shows the rules as they are now after a refused save, and saves from them", async () => {
    render(OPENED);
    pick("tool-rule-new_tool-rule", "block");
    server.refuse = true;
    await save();
    expect(document.body.textContent).toContain(CHANGED);
    expect(checked("tool-rule-add_issue_comment-rule")).toBe(
      "tool-rule-add_issue_comment-rule-allow",
    );

    render(NOW);
    expect(document.body.textContent).toContain(CHANGED);
    expect(checked("tool-rule-add_issue_comment-rule")).toBe(
      "tool-rule-add_issue_comment-rule-block",
    );
    expect(checked("tool-rule-new_tool-rule")).toBe(
      "tool-rule-new_tool-rule-default",
    );
    expect(byTestId("grant-tool-access-submit")!.hasAttribute("disabled")).toBe(
      true,
    );

    server.refuse = false;
    pick("tool-rule-new_tool-rule", "block");
    await save();
    expect(server.saved).toEqual([
      expect.objectContaining({ startedFrom: OPENED }),
      {
        agentId: "agent-triage",
        connectionId: "conn-github",
        access: { ...NOW, overrides: { ...NOW.overrides, new_tool: "block" } },
        startedFrom: NOW,
      },
    ]);
  });

  // TEST_SCENARIO: the stored access is read again while the owner edits, with no failed save, as when the window regains focus. The dialog keeps the owner's draft and still sends the access it started from, so the server can tell whether the rules changed.
  it("keeps the draft when the access is read again without a failed save", async () => {
    render(OPENED);
    pick("tool-rule-new_tool-rule", "block");
    render(NOW);
    expect(checked("tool-rule-new_tool-rule")).toBe(
      "tool-rule-new_tool-rule-block",
    );
    await save();
    expect(server.saved).toEqual([
      expect.objectContaining({ startedFrom: OPENED }),
    ]);
  });
});
