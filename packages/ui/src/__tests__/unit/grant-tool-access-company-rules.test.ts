// @vitest-environment happy-dom
// TEST_OVERVIEW: the company security policy's rules in an Agent's Tool access dialog, read-only. A rule that covers an operation shows under that operation, a rule of a whole tool under the tool, and a rule of the whole Agent once at the top, each with a lock, who it leaves the call to ("Company policy: only testers") and the policy's sentence quoted, and no control of its own. The Agent's own rule beside it stays editable. An Agent no company rule covers shows nothing extra.
import type {
  CompanyRulesForAgent,
  ConnectionView,
  GrantToolAccess,
} from "api-server-api";
import { shippedToolOperationsWith } from "api-server-api";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

const world = vi.hoisted(() => ({
  rules: undefined as CompanyRulesForAgent | undefined,
}));

vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../../auth.js", () => ({
  getUser: () => ({ profile: { sub: "owner-sub" } }),
}));
vi.mock("../../modules/company-policy/api/agent-rules.js", () => ({
  useCompanyRulesForAgent: () => ({ data: world.rules }),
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
    ],
    listedAt: new Date().toISOString(),
    listError: null,
  },
} as unknown as ConnectionView;

const ACCESS: GrantToolAccess = {
  read: "allow",
  write: "allow",
  overrides: {},
  operations: { issue_write: { close: "allow" } },
};

const RULES: CompanyRulesForAgent = {
  version: 2,
  agentWide: [
    {
      text: "The QA sign-off agent is used by testers only.",
      roles: ["tester"],
    },
  ],
  tools: [
    {
      tool: "issue_write",
      operation: "close",
      text: "Only testers may close issues.",
      roles: ["tester"],
    },
    {
      tool: "add_issue_comment",
      operation: null,
      text: "Developers and testers may comment on issues.",
      roles: ["developer", "tester"],
    },
  ],
};

let host: HTMLDivElement;
let root: Root;

const byTestId = (id: string) =>
  document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

function open() {
  act(() =>
    root.render(
      createElement(GrantToolAccessDialog, {
        agent: { id: "agent-qa", name: "qa-signoff" },
        connection: GITHUB,
        access: ACCESS,
        onClose: () => {},
      }),
    ),
  );
}

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  world.rules = undefined;
});

describe("company rules in the Tool access dialog", () => {
  // TEST_SCENARIO: the owner allows closing; the close operation still shows the company rule, with its lock, its label and the quoted sentence, beside the owner's own control, which stays editable.
  it("shows a company rule under its operation", () => {
    world.rules = RULES;
    open();
    const note = byTestId("tool-operation-issue_write-close-company")!;
    expect(note.textContent).toBe(
      "Company policy: only testers · “Only testers may close issues.”",
    );
    expect(note.querySelector("svg")).not.toBeNull();
    expect(note.querySelector("button, input, select")).toBeNull();
    const own = byTestId("tool-operation-issue_write-close-rule-block")!;
    expect(own).not.toBeNull();
    act(() => own.click());
    expect(byTestId("tool-operation-issue_write-close-company")).not.toBeNull();
  });

  // TEST_SCENARIO: a rule of a whole tool shows under the tool, naming both roles.
  it("shows a company rule under its tool", () => {
    world.rules = RULES;
    open();
    expect(byTestId("tool-rule-add_issue_comment-company")!.textContent).toBe(
      "Company policy: only developers or testers · “Developers and testers may comment on issues.”",
    );
  });

  // TEST_SCENARIO: a rule of the whole Agent shows once, at the top of the dialog, and nowhere under a tool.
  it("shows an Agent-wide rule at the top", () => {
    world.rules = RULES;
    open();
    const top = byTestId("grant-tool-access-company")!;
    expect(top.textContent).toContain(
      "Company policy: only testers · “The QA sign-off agent is used by testers only.”",
    );
    expect(
      document.body.textContent!.split(
        "The QA sign-off agent is used by testers only.",
      ).length,
    ).toBe(2);
    expect(top.querySelector("button, input, select")).toBeNull();
  });

  // TEST_SCENARIO: no company rule covers the Agent, or the rules have not loaded: the dialog shows nothing extra.
  it("shows nothing extra without covering rules", () => {
    for (const rules of [
      undefined,
      { version: 2, agentWide: [], tools: [] },
    ] satisfies (CompanyRulesForAgent | undefined)[]) {
      world.rules = rules;
      open();
      expect(byTestId("grant-tool-access-company")).toBeNull();
      expect(document.body.textContent).not.toContain("Company policy");
    }
  });
});
