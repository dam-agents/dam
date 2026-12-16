// @vitest-environment happy-dom
// TEST_OVERVIEW: the Agent's description in its Tool access dialog: once, at the top, read-only, in a region titled "This agent's description", cut short with "Show more" when long. No row and no group repeats the description's words or says who set its rule; a tool or an operation with its own rule has its own mode selected, not Default. An Agent with no description shows no such block.
import type { ConnectionView, GrantToolAccess } from "api-server-api";
import { shippedToolOperationsWith } from "api-server-api";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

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
  write: "ask",
  overrides: { issue_read: "allow", add_issue_comment: "block" },
  operations: { issue_write: { close: "block" } },
};

const SHORT_TEXT = "Reads and triages the issues of the repository.";
const LONG_TEXT = `${"Reads and triages the issues of the repository, labels each one, and comments with a summary of what it found. ".repeat(4)}Never closes issues.`;

let host: HTMLDivElement;
let root: Root;

const byTestId = (id: string) =>
  document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

function open(description?: string) {
  act(() =>
    root.render(
      createElement(GrantToolAccessDialog, {
        agent: {
          id: "agent-triage",
          name: "Triage",
          ...(description === undefined ? {} : { description }),
        },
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
});

describe("the Agent's description in the Tool access dialog", () => {
  // TEST_SCENARIO: a short description shows whole, at the top, in a region named "This agent's description", before the groups, with no toggle and no control.
  it("shows the description once, at the top", () => {
    open(SHORT_TEXT);
    const block = byTestId("grant-tool-access-description")!;
    const title = document.getElementById(
      block.getAttribute("aria-labelledby")!,
    )!;
    expect(title.textContent).toBe("This agent's description");
    expect(byTestId("grant-tool-access-description-text")!.textContent).toBe(
      SHORT_TEXT,
    );
    expect(byTestId("grant-tool-access-description-toggle")).toBeNull();
    expect(
      block.querySelector("input, textarea, [role=radiogroup]"),
    ).toBeNull();
    expect(
      block.compareDocumentPosition(byTestId("tool-group-read")!) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(document.body.textContent!.split(SHORT_TEXT).length).toBe(2);
  });

  // TEST_SCENARIO: a long description is cut short with "Show more", which shows it whole and turns into "Show less".
  it("folds a long description", () => {
    open(LONG_TEXT);
    const text = () =>
      byTestId("grant-tool-access-description-text")!.textContent!;
    const toggle = byTestId("grant-tool-access-description-toggle")!;
    expect(text().endsWith("…")).toBe(true);
    expect(text()).not.toContain("Never closes issues.");
    expect(toggle.textContent).toBe("Show more");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    act(() => toggle.click());
    expect(text()).toBe(LONG_TEXT);
    expect(toggle.textContent).toBe("Show less");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
  });

  // TEST_SCENARIO: no row or group says where its rule came from; the tools and the operation with their own rule have no "exception" badge and their own mode selected, not Default.
  it("keeps the rows free of origins", () => {
    open(SHORT_TEXT);
    act(() => byTestId("tool-group-read-toggle")!.click());
    expect(document.body.textContent).not.toContain("From the description");
    expect(document.body.textContent).not.toContain("Set by");
    expect(document.body.textContent).not.toContain("exception");
    for (const id of [
      "tool-rule-add_issue_comment-rule-default",
      "tool-operation-issue_write-close-rule-default",
    ])
      expect(byTestId(id)!.getAttribute("aria-checked")).toBe("false");
  });

  // TEST_SCENARIO: an Agent with no description, or only spaces, shows no description block.
  it("shows nothing without a description", () => {
    for (const description of [undefined, "", "   "]) {
      open(description);
      expect(byTestId("grant-tool-access-description")).toBeNull();
    }
  });
});
