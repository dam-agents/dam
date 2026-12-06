// @vitest-environment happy-dom
// TEST_OVERVIEW: where each rule came from, in the Tool access dialog. A rule filled in from the Agent's description says "From the description", with the description's own words; a rule a person set says "Set by" them ("you" for the viewer, else their email). A tool whose rule from the description equals its group's rule still shows it, and so does an operation of a tool. A draft that changes a rule hides its origin, since Save makes the rule the viewer's.
import type {
  ConnectionView,
  GrantToolAccess,
  GrantToolOrigin,
} from "api-server-api";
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

const ORIGINS: GrantToolOrigin[] = [
  {
    rule: { group: "write" },
    origin: "user",
    setBy: "owner-sub",
    setAt: "2026-12-06T09:00:00.000Z",
  },
  {
    rule: { tool: "issue_read" },
    origin: "description",
    reason: "Reads and triages the issues of the repository.",
    setBy: "sentry",
    setAt: "2026-12-06T10:00:00.000Z",
  },
  {
    rule: { tool: "add_issue_comment" },
    origin: "user",
    setBy: "editor-sub",
    setByEmail: "editor@example.com",
    setAt: "2026-12-06T10:00:00.000Z",
  },
  {
    rule: { tool: "issue_write", operation: "close" },
    origin: "description",
    reason: "Never closes issues.",
    setBy: "sentry",
    setAt: "2026-12-06T10:00:00.000Z",
  },
];

let host: HTMLDivElement;
let root: Root;

const byTestId = (id: string) =>
  document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

function open() {
  act(() =>
    root.render(
      createElement(GrantToolAccessDialog, {
        agent: { id: "agent-triage", name: "Triage" },
        connection: GITHUB,
        access: ACCESS,
        origins: ORIGINS,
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

describe("origins in the Tool access dialog", () => {
  // TEST_SCENARIO: a rule from the description, of a tool and of an operation, shows "From the description" with the description's words; a rule someone else set shows their email, and one the viewer set says "you".
  it("shows each rule's origin", () => {
    open();
    act(() => byTestId("tool-group-read-toggle")!.click());
    expect(byTestId("tool-rule-issue_read-origin")!.textContent).toBe(
      "From the description: “Reads and triages the issues of the repository.”",
    );
    expect(
      byTestId("tool-operation-issue_write-close-origin")!.textContent,
    ).toBe("From the description: “Never closes issues.”");
    expect(byTestId("tool-rule-add_issue_comment-origin")!.textContent).toBe(
      "Set by editor@example.com",
    );
    expect(byTestId("tool-group-write-origin")!.textContent).toBe("Set by you");
    expect(
      byTestId("tool-operation-issue_write-close-origin")!.dataset.origin,
    ).toBe("description");
  });

  // TEST_SCENARIO: the viewer changes the description's block of the close operation to Allow in the draft. Its origin goes from the dialog, since saving makes the rule theirs; the other rules keep theirs.
  it("hides the origin of a rule the draft changes", () => {
    open();
    act(() => byTestId("tool-operation-issue_write-close-rule-allow")!.click());
    expect(byTestId("tool-operation-issue_write-close-origin")).toBeNull();
    expect(byTestId("tool-rule-add_issue_comment-origin")).not.toBeNull();
  });
});
