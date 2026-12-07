// @vitest-environment happy-dom
// TEST_OVERVIEW: Ask once in the Tool access dialog. Each rule offers Allow, Ask always, Ask once and Block. An Ask once rule with a remembered answer shows it under the rule: the verdict, who gave it ("you" for the viewer, else their email) and when, with Ask again, which forgets that answer at once, apart from Save, and the answer goes from the dialog. A draft that changes the rule's mode hides the answer, since Save forgets it. The summary counts Ask once as asking. An operation of a tool with its own Ask once rule shows its remembered answer the same way.
import type {
  ConnectionView,
  GrantToolAccess,
  GrantToolAnswer,
} from "api-server-api";
import { shippedToolOperationsWith } from "api-server-api";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

const server = vi.hoisted(() => ({ reset: [] as unknown[] }));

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
    mutateAsync: async () => {},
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
    mutate: (vars: unknown, opts?: { onSuccess?: () => void }) => {
      server.reset.push(vars);
      opts?.onSuccess?.();
    },
  }),
}));

const { GrantToolAccessDialog } =
  await import("../../modules/connections/components/grant-tool-access-dialog.js");

const NOTES = {
  id: "conn-notes",
  name: "notes",
  templateId: "custom-mcp",
  authKind: "header",
  status: "active",
  toolAccess: {
    modes: ["allow-all", "read-only", "needs-approval"],
    defaultMode: "allow-all",
    operations: shippedToolOperationsWith().names,
    tools: [
      { name: "notes_search", readOnly: true },
      { name: "notes_write", readOnly: false },
      { name: "notes_delete", readOnly: false },
      { name: "issue_write", readOnly: false },
    ],
    listedAt: new Date().toISOString(),
    listError: null,
  },
} as unknown as ConnectionView;

const ASK_ONCE: GrantToolAccess = {
  read: "ask_once",
  write: "ask",
  overrides: { notes_delete: "ask_once" },
};

const ANSWERS: GrantToolAnswer[] = [
  {
    rule: { group: "read" },
    verdict: "allow",
    answeredBy: "owner-sub",
    answeredAt: "2026-12-06T10:00:00.000Z",
  },
];

let host: HTMLDivElement;
let root: Root;

const byTestId = (id: string) =>
  document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

function open(
  access: GrantToolAccess,
  answers: readonly GrantToolAnswer[] = [],
) {
  act(() =>
    root.render(
      createElement(GrantToolAccessDialog, {
        agent: { id: "agent-notes", name: "Note taker" },
        connection: NOTES,
        access,
        answers,
        onClose: () => {},
      }),
    ),
  );
}

beforeEach(() => {
  server.reset = [];
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("Ask once in the Tool access dialog", () => {
  // TEST_SCENARIO: every rule's control offers the four modes, labelled Allow, Ask always, Ask once and Block, and the saved Ask once is the one checked.
  it("offers Allow, Ask always, Ask once and Block", () => {
    open({ read: "allow", write: "ask_once", overrides: {} });
    const control = byTestId("tool-group-write-rule")!;
    expect(
      [...control.querySelectorAll('[role="radio"]')].map((r) =>
        r.textContent?.trim(),
      ),
    ).toEqual(["Allow", "Ask always", "Ask once", "Block"]);
    expect(
      byTestId("tool-group-write-rule-ask_once")!.getAttribute("aria-checked"),
    ).toBe("true");
    expect(byTestId("grant-tool-access-summary")!.textContent).toBe(
      "Asks once before writing",
    );
  });

  // TEST_SCENARIO: the rule of the tools that read remembers an allow the viewer gave, and notes_delete, an exception with its own Ask once rule among the tools that post or change, which ask always, a deny someone else gave. Each shows under its rule with its verdict, who and when, and Ask again.
  it("shows each remembered answer with who gave it and when", () => {
    open(ASK_ONCE, [
      ...ANSWERS,
      {
        rule: { tool: "notes_delete" },
        verdict: "deny",
        answeredBy: "editor-sub",
        answeredByEmail: "editor@example.com",
        answeredAt: "2026-12-06T11:00:00.000Z",
      },
    ]);
    const group = byTestId("tool-group-read-answer-text")!.textContent!;
    expect(group).toMatch(/^Remembered: Allowed by you on /);
    expect(group).toContain("2026");
    expect(byTestId("tool-group-read-answer")!.dataset.verdict).toBe("allow");
    expect(byTestId("tool-rule-notes_delete-answer-text")!.textContent).toMatch(
      /^Remembered: Denied by editor@example\.com on /,
    );
    expect(byTestId("tool-rule-notes_write-answer")).toBeNull();
    expect(byTestId("tool-group-read-answer-ask-again")!.textContent).toBe(
      "Ask again",
    );
  });

  // TEST_SCENARIO: the viewer chooses Ask again on the group's answer. The reset goes to the server for that one rule at once, without Save, and the answer goes from the dialog.
  it("forgets an answer on Ask again", () => {
    open(ASK_ONCE, ANSWERS);
    act(() => byTestId("tool-group-read-answer-ask-again")!.click());
    expect(server.reset).toEqual([
      {
        agentId: "agent-notes",
        connectionId: "conn-notes",
        rule: { group: "read" },
      },
    ]);
    expect(byTestId("tool-group-read-answer")).toBeNull();
    expect(byTestId("grant-tool-access-submit")!.hasAttribute("disabled")).toBe(
      true,
    );
  });

  // TEST_SCENARIO: issue_write's close operation has its own Ask once rule, which remembers a deny. The operation's row offers the four modes and shows the answer with Ask again, which resets that one operation's rule.
  it("shows the remembered answer of one operation, with Ask again", () => {
    open(
      {
        read: "allow",
        write: "allow",
        overrides: {},
        operations: { issue_write: { close: "ask_once" } },
      },
      [
        {
          rule: { tool: "issue_write", operation: "close" },
          verdict: "deny",
          answeredBy: "owner-sub",
          answeredAt: "2026-12-06T10:00:00.000Z",
        },
      ],
    );
    const control = byTestId("tool-operation-issue_write-close-rule")!;
    expect(
      [...control.querySelectorAll('[role="radio"]')].map((r) =>
        r.textContent?.trim(),
      ),
    ).toEqual([
      "Allow",
      "Ask always",
      "Ask once",
      "Block",
      expect.stringMatching(/^Default \(/),
    ]);
    expect(
      byTestId("tool-operation-issue_write-close-answer-text")!.textContent,
    ).toMatch(/^Remembered: Denied by you on /);
    expect(byTestId("tool-operation-issue_write-label-answer")).toBeNull();
    act(() =>
      byTestId("tool-operation-issue_write-close-answer-ask-again")!.click(),
    );
    expect(server.reset).toEqual([
      {
        agentId: "agent-notes",
        connectionId: "conn-notes",
        rule: { tool: "issue_write", operation: "close" },
      },
    ]);
    expect(byTestId("tool-operation-issue_write-close-answer")).toBeNull();
  });

  // TEST_SCENARIO: the draft changes the rule of the tools that read from Ask once to Ask always. Saving will forget the answer, so the dialog stops showing it; back to Ask once, it shows again.
  it("hides an answer while the draft changes its rule's mode", () => {
    open(ASK_ONCE, ANSWERS);
    act(() => byTestId("tool-group-read-rule-ask")!.click());
    expect(byTestId("tool-group-read-answer")).toBeNull();
    act(() => byTestId("tool-group-read-rule-ask_once")!.click());
    expect(byTestId("tool-group-read-answer")).not.toBeNull();
  });
});
