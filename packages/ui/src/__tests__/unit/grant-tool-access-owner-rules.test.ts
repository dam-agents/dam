// @vitest-environment happy-dom
// TEST_OVERVIEW: the rules a person set, and the Default choice, in an Agent's Tool access dialog. No row carries an "exception" badge. Every tool and operation row has a fifth choice, "Default (<the rule it follows>)": a tool's group's Default, an operation's tool rule, selected while the row has no rule of its own; choosing it removes the row's rule, and Save stores none. A rule a person set shows "Changed by you" (or their email) and when it last changed, a group's beside its Default; a rule from the description, or copied from the release before, shows nothing. Only a rule a person set, on a scope the description has a rule for, has "Reset to the description", also one equal to the description's, which puts the description's mode back in the draft at once. Save sends, beside the access, the rules picked by hand as chosen and the rules reset as reset to the description.
import type {
  ConnectionView,
  GrantToolAccess,
  GrantToolOrigin,
  ToolRule,
} from "api-server-api";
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
  write: "ask_once",
  overrides: { issue_read: "block", add_issue_comment: "allow" },
  operations: { issue_write: { close: "allow", label: "block" } },
};

const OWNER_AT = "2026-12-07T13:27:00.000Z";
const EDITOR_AT = "2026-12-06T09:05:00.000Z";

const ORIGINS: GrantToolOrigin[] = [
  {
    rule: { group: "write" },
    origin: "user",
    setBy: "owner-sub",
    setAt: OWNER_AT,
  },
  {
    rule: { tool: "add_issue_comment" },
    origin: "user",
    described: { rule: "block", reason: "Never comments on issues." },
    setBy: "owner-sub",
    setAt: OWNER_AT,
  },
  {
    rule: { tool: "issue_read" },
    origin: "description",
    reason: "Never reads issues.",
    setBy: "sentry",
    setAt: OWNER_AT,
  },
  {
    rule: { tool: "issue_write", operation: "close" },
    origin: "user",
    setBy: "editor-sub",
    setByEmail: "editor@example.com",
    setAt: EDITOR_AT,
  },
  {
    rule: { tool: "issue_write", operation: "label" },
    origin: "migrated",
    setBy: "owner-sub",
    setAt: OWNER_AT,
  },
];

const AT = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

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

function open(
  access: GrantToolAccess = ACCESS,
  origins: GrantToolOrigin[] = ORIGINS,
) {
  act(() =>
    root.render(
      createElement(GrantToolAccessDialog, {
        agent: { id: "agent-triage", name: "Triage" },
        connection: GITHUB,
        access,
        origins,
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

describe("the Default choice of a row", () => {
  // TEST_SCENARIO: no row shows an "exception" badge, though four rules differ from what they would follow.
  it("shows no exception badge", () => {
    open();
    expect(document.body.textContent).not.toContain("exception");
  });

  // TEST_SCENARIO: new_tool, which the server added after the rules were set, has no rule of its own: Default is selected and says what it follows, the group's Ask once, and follows the group's change to Block.
  it("selects Default on a row without its own rule, naming the group's mode", () => {
    open();
    const base = "tool-rule-new_tool-rule";
    expect(checked(base)).toBe(`${base}-default`);
    expect(byTestId(`${base}-default`)!.textContent).toBe("Default (Ask once)");
    expect(byTestId(`${base}-default`)!.getAttribute("role")).toBe("radio");
    pick("tool-group-write-rule", "block");
    expect(byTestId(`${base}-default`)!.textContent).toBe("Default (Block)");
    expect(checked(base)).toBe(`${base}-default`);
  });

  // TEST_SCENARIO: the owner chooses Default on add_issue_comment and on the label operation: each follows what it would (the group's Ask once; issue_write's rule, also Ask once), and Save stores neither rule.
  it("removes the row's own rule, and Save stores none", async () => {
    open();
    pick("tool-rule-add_issue_comment-rule", "default");
    expect(checked("tool-rule-add_issue_comment-rule")).toBe(
      "tool-rule-add_issue_comment-rule-default",
    );
    const label = "tool-operation-issue_write-label-rule";
    expect(byTestId(`${label}-default`)!.textContent).toBe(
      "Default (Ask once)",
    );
    pick(label, "default");
    expect(checked(label)).toBe(`${label}-default`);
    await act(async () => byTestId("grant-tool-access-submit")!.click());
    expect(server.saved).toEqual([
      {
        agentId: "agent-triage",
        connectionId: "conn-github",
        access: {
          read: "allow",
          write: "ask_once",
          overrides: { issue_read: "block" },
          operations: { issue_write: { close: "allow" } },
        },
        startedFrom: ACCESS,
      },
    ]);
  });

  // TEST_SCENARIO: issue_write gets its own Block; the reopen operation, with no rule of its own, shows "Default (Block)", its tool's rule, not the group's.
  it("makes an operation's Default follow its tool", () => {
    open();
    pick("tool-rule-issue_write-rule", "block");
    const reopen = "tool-operation-issue_write-reopen-rule";
    expect(checked(reopen)).toBe(`${reopen}-default`);
    expect(byTestId(`${reopen}-default`)!.textContent).toBe("Default (Block)");
  });
});

describe("a rule a person set", () => {
  // TEST_SCENARIO: the viewer's own rules say "Changed by you" with when; the editor's close rule names the editor; the group the viewer set shows its mark under its Default, on the line of its count; the description's issue_read rule and the migrated label rule show none.
  it("shows who changed it and when", () => {
    open();
    expect(byTestId("tool-rule-add_issue_comment-changed")!.textContent).toBe(
      `Changed by you · last changed ${AT.format(new Date(OWNER_AT))}`,
    );
    expect(
      byTestId("tool-operation-issue_write-close-changed")!.textContent,
    ).toBe(
      `Changed by editor@example.com · last changed ${AT.format(new Date(EDITOR_AT))}`,
    );
    expect(byTestId("tool-group-write-changed")!.textContent).toBe(
      `Changed by you · last changed ${AT.format(new Date(OWNER_AT))}`,
    );
    expect(byTestId("tool-group-write-changed")!.parentElement).toBe(
      byTestId("tool-group-write-exceptions")!.parentElement,
    );
    expect(
      byTestId("tool-group-write-exceptions")!.parentElement!.textContent,
    ).toBe(
      `${byTestId("tool-group-write-exceptions")!.textContent} · Changed by you · last changed ${AT.format(new Date(OWNER_AT))}`,
    );
    expect(byTestId("tool-group-read-changed")).toBeNull();
    expect(byTestId("tool-rule-issue_read-changed")).toBeNull();
    expect(byTestId("tool-operation-issue_write-label-changed")).toBeNull();
  });

  // TEST_SCENARIO: only add_issue_comment, the viewer's rule on a scope the description blocks, has "Reset to the description"; the editor's close rule (no description rule), the description's issue_read rule and the migrated label rule have no Reset. The Reset puts Block in the draft at once and goes, and Save sends it.
  it("resets to the description only where the description has a rule", async () => {
    open();
    const reset = byTestId("tool-rule-add_issue_comment-reset")!;
    expect(reset.textContent).toBe("Reset to the description");
    expect(reset.getAttribute("aria-label")).toBe(
      "Reset add_issue_comment to the description",
    );
    for (const id of [
      "tool-operation-issue_write-close-reset",
      "tool-rule-issue_read-reset",
      "tool-operation-issue_write-label-reset",
      "tool-rule-new_tool-reset",
    ])
      expect(byTestId(id)).toBeNull();
    act(() => reset.click());
    expect(checked("tool-rule-add_issue_comment-rule")).toBe(
      "tool-rule-add_issue_comment-rule-block",
    );
    expect(byTestId("tool-rule-add_issue_comment-reset")).toBeNull();
    expect(byTestId("tool-rule-add_issue_comment-changed")).toBeNull();
    await act(async () => byTestId("grant-tool-access-submit")!.click());
    expect(server.saved).toEqual([
      expect.objectContaining({
        access: expect.objectContaining({
          overrides: { issue_read: "block", add_issue_comment: "block" },
        }),
      }),
    ]);
  });

  // TEST_SCENARIO: the owner picks Block for add_issue_comment and then Allow again, the rule it has, as a click away and back. The access is the one saved, yet Save is on and sends add_issue_comment as chosen, so the rule stays the owner's also where it equals the description's.
  it("sends a rule picked by hand as chosen, also one equal to the rule saved", async () => {
    open();
    pick("tool-rule-add_issue_comment-rule", "block");
    pick("tool-rule-add_issue_comment-rule", "allow");
    await act(async () => byTestId("grant-tool-access-submit")!.click());
    expect(server.saved).toEqual([
      {
        agentId: "agent-triage",
        connectionId: "conn-github",
        access: ACCESS,
        chosen: [{ tool: "add_issue_comment" }],
        startedFrom: ACCESS,
      },
    ]);
  });

  // TEST_SCENARIO: the owner's Block of add_issue_comment equals the description's Block. It is still the owner's, so it has "Reset to the description"; the Reset changes no mode, hides the owner's mark, and Save sends the rule as reset to the description.
  it("resets a rule equal to the description's, and sends the reset", async () => {
    open({
      ...ACCESS,
      overrides: { ...ACCESS.overrides, add_issue_comment: "block" },
    });
    act(() => byTestId("tool-rule-add_issue_comment-reset")!.click());
    expect(byTestId("tool-rule-add_issue_comment-reset")).toBeNull();
    expect(byTestId("tool-rule-add_issue_comment-changed")).toBeNull();
    await act(async () => byTestId("grant-tool-access-submit")!.click());
    expect(server.saved).toEqual([
      expect.objectContaining({
        resetToDescription: [{ tool: "add_issue_comment" }],
      }),
    ]);
    expect(server.saved[0]).not.toHaveProperty("chosen");
  });

  // TEST_SCENARIO: the group rules of a new grant, which nobody chose, show no "Changed by" mark, though they are stored as set by the owner; the owner's own tool rule still shows its mark.
  it("shows no mark on the group rules a new grant starts with", () => {
    open(ACCESS, [
      ...ORIGINS.filter((o) => !("group" in o.rule)),
      ...(["read", "write"] as const).map(
        (group): GrantToolOrigin => ({
          rule: { group },
          origin: "user",
          chosen: false,
          setBy: "owner-sub",
          setAt: OWNER_AT,
        }),
      ),
    ]);
    expect(byTestId("tool-group-read-changed")).toBeNull();
    expect(byTestId("tool-group-write-changed")).toBeNull();
    expect(byTestId("tool-rule-add_issue_comment-changed")).not.toBeNull();
  });
});
