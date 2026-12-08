// @vitest-environment happy-dom
// TEST_OVERVIEW: The Tool access dialog shows the operations of a tool as the Connection reads them, from the `operations` its view carries: the shipped ones with its Template's own over them. A tool only the Template defines expands into the Template's operations, and a Template that replaces issue_write shows its own operations of issue_write in place of the shipped six. A Connection whose view names no operations of a tool shows that tool as one row.
import type {
  ConnectionView,
  GrantToolAccess,
  ToolOperationNames,
} from "api-server-api";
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

const SHIPPED = shippedToolOperationsWith().names;

const connectionOf = (operations: ToolOperationNames): ConnectionView =>
  ({
    id: "conn-tickets",
    name: "tickets",
    templateId: "tickets",
    authKind: "header",
    status: "active",
    toolAccess: {
      mode: "needs-approval",
      modes: ["allow-all", "read-only", "needs-approval"],
      defaultMode: "allow-all",
      operations,
      tools: [
        { name: "ticket_read", readOnly: true },
        { name: "ticket_write", readOnly: false },
        { name: "issue_write", readOnly: false },
      ],
      listedAt: new Date().toISOString(),
      listError: null,
    },
  }) as unknown as ConnectionView;

const ASKS: GrantToolAccess = { read: "allow", write: "ask", overrides: {} };

let host: HTMLDivElement;
let root: Root;

const byTestId = (id: string) =>
  document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

function open(connection: ConnectionView, access: GrantToolAccess = ASKS) {
  act(() =>
    root.render(
      createElement(GrantToolAccessDialog, {
        agent: { id: "agent-triage", name: "Triage" },
        connection,
        access,
        onClose: () => {},
      }),
    ),
  );
}

function operationRows(tool: string): string[] | null {
  const toggle = byTestId(`tool-rule-${tool}-operations-toggle`);
  if (!toggle) return null;
  if (!byTestId(`tool-rule-${tool}-operations`)) act(() => toggle.click());
  return [
    ...byTestId(`tool-rule-${tool}-operations`)!.querySelectorAll("li"),
  ].map((li) => li.dataset.testid!.replace(`tool-operation-${tool}-`, ""));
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

describe("the operations of a Connection's tools in the Tool access dialog", () => {
  // TEST_SCENARIO: the Tickets Template defines ticket_write's operations, resolve and comment. Its row expands into them, each with its own control, beside the shipped issue_write; a rule of resolve is saved as a rule of that operation alone.
  it("lists a Template's own tool's operations", async () => {
    open(connectionOf({ ...SHIPPED, ticket_write: ["resolve", "comment"] }));
    expect(operationRows("ticket_write")).toEqual(["resolve", "comment"]);
    expect(operationRows("issue_write")).toEqual([
      "close",
      "reopen",
      "assign",
      "label",
      "edit",
      "create",
    ]);
    expect(operationRows("ticket_read")).toBeNull();
    act(() =>
      byTestId("tool-operation-ticket_write-resolve-rule-block")!.click(),
    );
    await act(async () => byTestId("grant-tool-access-submit")!.click());
    expect(server.saved).toEqual([
      expect.objectContaining({
        access: expect.objectContaining({
          operations: { ticket_write: { resolve: "block" } },
        }),
      }),
    ]);
  });

  // TEST_SCENARIO: a Template that replaces issue_write with create and change shows those two under issue_write, not the shipped six; a Connection whose view names no operations shows every tool as one row.
  it("shows a replaced tool's own operations, and none where the view names none", () => {
    open(connectionOf({ issue_write: ["create", "change"] }));
    expect(operationRows("issue_write")).toEqual(["create", "change"]);
    expect(operationRows("ticket_write")).toBeNull();
    act(() => root.unmount());
    root = createRoot(host);
    open(connectionOf({}));
    expect(operationRows("issue_write")).toBeNull();
  });
});
