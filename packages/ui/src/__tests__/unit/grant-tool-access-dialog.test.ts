// @vitest-environment happy-dom
// TEST_OVERVIEW: The Tool access dialog for one Agent on one MCP connection. Its subtitle names the connection and the Agent. It shows two groups, "Tools that read" and "Tools that post or change", each with an Allow / Ask / Block control and a count; a group opens to its tools, each with the same control, and a tool that differs from its group is an exception with a reset that a closed group names. One line says a tool the server adds later follows the second group. Save sends the Agent's whole access for that one grant, and the saved access shows again when the dialog opens on it. A tool with its own rule that the tool list does not name shows in the second group too, marked as not in the tool list, with its control and a reset, because the gateway applies its rule. Under a tool the owner adds, changes and removes rules for some of its calls: conditions on the call's arguments, and what such a call gets. The arguments are read from the MCP server each time that form opens and do not change under it; where the server says none, the owner types the names.
import type {
  ArgumentRule,
  ConnectionView,
  GrantToolAccess,
  ToolArgument,
  ToolRule,
} from "api-server-api";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

const server = vi.hoisted(() => ({
  saved: [] as unknown[],
  refreshed: [] as unknown[],
  asked: vi.fn(),
  listArguments: async (): Promise<unknown> => [],
}));

vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: ReactNode }) => children,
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

vi.mock("../../trpc.js", () => ({
  trpc: {
    connections: {
      listToolArguments: {
        queryOptions: (asked: unknown) => {
          server.asked(asked);
          return {
            queryKey: ["arguments"],
            queryFn: () => server.listArguments(),
          };
        },
      },
    },
  },
}));

const { focusManager, QueryClient, QueryClientProvider } =
  await import("@tanstack/react-query");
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
  connection: ConnectionView = SLACK,
  restricted = false,
) {
  const dialog = createElement(GrantToolAccessDialog, {
    agent: { id: "agent-standup", name: "Standup writer", restricted },
    connection,
    access,
    onClose: () => closed++,
  });
  const client = new QueryClient();
  act(() =>
    root.render(createElement(QueryClientProvider, { client }, dialog)),
  );
}

function pick(control: string, rule: ToolRule) {
  act(() => byTestId(`${control}-${rule}`)!.click());
}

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
  // TEST_SCENARIO: the dialog is about one Agent on one connection, so its subtitle names both; the two groups carry their counts, the tools that post or change open at once, and the line about tools added later names that group.
  it("opens for one Agent with the two groups", () => {
    open(READ_ONLY);
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("Tool access");
    expect(dialog.textContent).toContain("slack-account · for Standup writer");
    expect(byTestId("tool-group-read")!.textContent).toContain(
      "Tools that read2",
    );
    expect(byTestId("tool-group-write")!.textContent).toContain(
      "Tools that post or change3",
    );
    expect(byTestId("tool-rule-slack_read_channel")).toBeNull();
    expect(byTestId("tool-rule-slack_send_message")).not.toBeNull();
    expect(dialog.textContent).toContain(
      "A tool the server adds later follows “Tools that post or change”.",
    );
    expect(byTestId("grant-tool-access-summary")!.textContent).toBe(
      "Read only",
    );
    expect(dialog.textContent).toContain("Tools listed");
  });

  // TEST_SCENARIO: nothing changed yet, so Save waits; a group control changes the whole group and the summary at once.
  it("changes a whole group", () => {
    open(READ_ONLY);
    expect(byTestId("grant-tool-access-submit")!.hasAttribute("disabled")).toBe(
      true,
    );
    pick("tool-group-write-rule", "ask");
    expect(byTestId("grant-tool-access-summary")!.textContent).toBe(
      "Asks before writing",
    );
    expect(
      byTestId("tool-rule-slack_send_message-rule-ask")!.getAttribute(
        "aria-checked",
      ),
    ).toBe("true");
    expect(byTestId("grant-tool-access-submit")!.hasAttribute("disabled")).toBe(
      false,
    );
  });

  // TEST_SCENARIO: one tool set apart from its group is marked as an exception with a reset; the closed group still names it, and reset makes it follow its group again.
  it("sets one tool as an exception", () => {
    open(READ_ONLY);
    pick("tool-rule-slack_add_reaction-rule", "allow");
    const row = byTestId("tool-rule-slack_add_reaction")!;
    expect(row.dataset.exception).toBe("true");
    expect(row.textContent).toContain("exception");
    expect(byTestId("grant-tool-access-summary")!.textContent).toBe(
      "1 writes without asking · 2 blocked",
    );

    act(() => byTestId("tool-group-write-toggle")!.click());
    expect(byTestId("tool-rule-slack_add_reaction")).toBeNull();
    expect(byTestId("tool-group-write-exceptions")!.textContent).toBe(
      "1 exception: slack_add_reaction allowed",
    );

    act(() => byTestId("tool-group-write-toggle")!.click());
    act(() => byTestId("tool-rule-slack_add_reaction-reset")!.click());
    expect(byTestId("tool-rule-slack_add_reaction")!.dataset.exception).toBe(
      undefined,
    );
    expect(byTestId("tool-group-write-exceptions")).toBeNull();
  });

  // TEST_SCENARIO: Save sends this Agent's whole access for this one connection, a group rule and an exception together, and closes; opened again on what was saved, the dialog shows the same group rule and the same exception.
  it("saves a group rule and an exception, and shows them again", async () => {
    open(READ_ONLY);
    pick("tool-group-write-rule", "ask");
    pick("tool-rule-slack_create_canvas-rule", "block");
    await save();

    const saved = {
      read: "allow",
      write: "ask",
      overrides: { slack_create_canvas: "block" },
    } satisfies GrantToolAccess;
    expect(server.saved).toEqual([
      {
        agentId: "agent-standup",
        connectionId: "conn-slack",
        access: saved,
      },
    ]);
    expect(closed).toBe(1);

    act(() => root.unmount());
    root = createRoot(host);
    open(saved);
    expect(
      byTestId("tool-group-write-rule-ask")!.getAttribute("aria-checked"),
    ).toBe("true");
    expect(byTestId("tool-rule-slack_create_canvas")!.dataset.exception).toBe(
      "true",
    );
    expect(byTestId("grant-tool-access-summary")!.textContent).toBe(
      "Asks before 2 tools · 1 blocked",
    );
  });

  // TEST_SCENARIO: Refresh reads the connection's tool list again.
  it("refreshes the tool list", () => {
    open(READ_ONLY);
    act(() => byTestId("tool-access-refresh")!.click());
    expect(server.refreshed).toEqual([{ id: "conn-slack" }]);
  });

  // TEST_SCENARIO: the tool list failed to load and the owner allowed slack_send_message from the CLI; the dialog shows that tool under "Tools that post or change" as not in the tool list, the summary warns, and Reset takes the rule away.
  it("shows a tool rule the tool list does not name", async () => {
    const unread = {
      ...SLACK,
      toolAccess: { ...SLACK.toolAccess!, tools: null, listedAt: null },
    } as ConnectionView;
    open({ ...READ_ONLY, overrides: { slack_send_message: "allow" } }, unread);
    const row = byTestId("tool-rule-slack_send_message")!;
    expect(row.closest('[data-testid="tool-group-write"]')).not.toBeNull();
    expect(byTestId("tool-rule-slack_send_message-unlisted")!.textContent).toBe(
      "not in the tool list",
    );
    expect(byTestId("tool-group-write")!.textContent).toContain(
      "Tools that post or change1",
    );
    expect(
      byTestId("tool-rule-slack_send_message-rule-allow")!.getAttribute(
        "aria-checked",
      ),
    ).toBe("true");
    expect(byTestId("grant-tool-access-summary")!.textContent).toBe(
      "Read only, except 1 writes without asking",
    );
    expect(byTestId("grant-tool-access-summary")!.dataset.tone).toBe("writes");

    act(() => byTestId("tool-rule-slack_send_message-reset")!.click());
    expect(byTestId("tool-rule-slack_send_message")).toBeNull();
    expect(byTestId("grant-tool-access-summary")!.textContent).toBe(
      "Read only",
    );
    await save();
    expect(server.saved).toEqual([
      {
        agentId: "agent-standup",
        connectionId: "conn-slack",
        access: READ_ONLY,
      },
    ]);
  });
});

describe("the rules of a tool for some calls", () => {
  const tool = WRITES[0]!;
  const rules = `argument-rules-${tool}`;
  const required = false;
  const ARGUMENTS: readonly ToolArgument[] = [
    { name: "method", type: "text", values: ["create", "update"], required },
    { name: "number", type: "number", required },
    { name: "labels", type: "list", required },
    { name: "flags", type: "list", items: "boolean", required },
  ];
  const ANOTHER = "\n";

  async function step(change: () => void) {
    await act(async () => change());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 5)));
  }
  const field = (name: string, i = 0) =>
    byTestId(`argument-expression-${i}${name}`) as HTMLInputElement;
  const text = (id: string) => byTestId(id)!.textContent;
  const click = (id: string) => step(() => byTestId(id)!.click());
  const press = (label: string) =>
    step(() =>
      document.querySelector<HTMLElement>(`[aria-label='${label}']`)!.click(),
    );
  const fill = (name: string, value: string, i = 0) =>
    step(() => {
      const input = field(name, i);
      const type = Object.getPrototypeOf(input);
      Object.getOwnPropertyDescriptor(type, "value")!.set!.call(input, value);
      const event = input.tagName === "SELECT" ? "change" : "input";
      input.dispatchEvent(new Event(event, { bubbles: true }));
    });
  const add = () => click(`${rules}-add`);
  const edit = () => click(`${rules}-0-edit`);
  const keep = () => click("argument-rule-submit");
  const openWith = (entry: GrantToolAccess["overrides"][string]) =>
    open({ read: "allow", write: "ask", overrides: { [tool]: entry } });
  const saved = async () => {
    await save();
    const { access } = server.saved[server.saved.length - 1] as {
      access: GrantToolAccess;
    };
    return access.overrides[tool];
  };

  beforeEach(() => {
    server.listArguments = async () => ARGUMENTS;
  });

  afterEach(() => focusManager.setFocused(undefined));

  // TEST_SCENARIO: the owner blocks updates of an issue. The form asks for an argument first and for values once one is named. They type a name, go back to the list, and pick one argument and then another: nothing filled in for the earlier ones is left, and a value they untick is out. The rule shows in words under the tool, the summary counts it, and Save sends it.
  it("adds a rule picked from what the server lists", async () => {
    open({ ...READ_ONLY, write: "ask" });
    await add();
    const asked = { id: SLACK.id, tool };
    expect(server.asked).toHaveBeenLastCalledWith(asked);
    await keep();
    expect(field("").textContent).toContain("Name an argument");
    expect(field("-value")).toBeNull();
    await fill("-key", ANOTHER);
    expect(document.activeElement).toBe(field("-typed-key"));
    await fill("-typed-key", "other");
    await fill("-value", "x");
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true });
    await step(() => field("-value").dispatchEvent(enter));
    expect(field("-value-items").textContent).toContain('"x"');
    await click("argument-expression-0-pick");
    expect(field("-key").value).toBe("");
    await fill("-key", "number");
    expect(field("-value-items")).toBeNull();
    await fill("-value", "5");
    await click("argument-expression-0-value-add");
    await fill("-value", "left behind");
    await fill("-key", "method");
    for (const value of ["create", "update", "create"])
      await click(`argument-expression-0-value-${value}`);
    await click("argument-rule-add-expression");
    await fill("-key", "flags", 1);
    await click("argument-expression-1-value-true");
    const form = document.body.textContent;
    expect(form).toContain("all of these hold");
    expect(form).toContain("the tool’s own, Ask.");
    expect(byTestId("argument-rule-exact")).not.toBeNull();
    await keep();
    expect(text(`${rules}-0`)).toContain(
      'Block when method is "update" and flags has any of true',
    );
    const counted = `Rules for some calls: ${tool}`;
    expect(text("tool-group-write-exceptions")).toContain(counted);
    expect(text("grant-tool-access-summary")).toContain("some calls of 1 tool");
    const matchExpressions = [
      { key: "method", operator: "In", values: ["update"] },
      { key: "flags", operator: "AnyIn", values: [true] },
    ];
    const when = [{ matchExpressions, rule: "block" }];
    expect(await saved()).toEqual({ when });
  });

  // TEST_SCENARIO: the owner blocks calls whose title is empty. Add is off in an empty field for a number, and on for a text: Enter there adds nothing, Add adds the empty text, and Save sends it.
  it("adds the empty text as a value", async () => {
    open({ ...READ_ONLY, write: "ask" });
    await add();
    await fill("-key", "number");
    expect(field("-value-add").hasAttribute("disabled")).toBe(true);
    await fill("-key", ANOTHER);
    await fill("-typed-key", "title");
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true });
    await step(() => field("-value").dispatchEvent(enter));
    expect(field("-value-items")).toBeNull();
    await click("argument-expression-0-value-add");
    expect(field("-value-items").textContent).toContain('""');
    await keep();
    const matchExpressions = [{ key: "title", operator: "In", values: [""] }];
    expect(await saved()).toEqual({
      when: [{ matchExpressions, rule: "block" }],
    });
  });

  // TEST_SCENARIO: a stored rule compares a path of several hundred letters without a space. Its line in the list breaks inside that path, so the line and its Edit stay inside the dialog.
  it("wraps a long value of a rule inside the dialog", async () => {
    const path = "folder/".repeat(50);
    const matchExpressions: ArgumentRule["matchExpressions"] = [
      { key: "path", operator: "In", values: [path] },
    ];
    openWith({ rule: "allow", when: [{ matchExpressions, rule: "block" }] });
    await click(`${rules}-toggle`);
    const words = byTestId(`${rules}-0`)!.querySelector("span")!;
    expect(words.textContent).toContain(path);
    expect(words.className).toContain("wrap-anywhere");
    expect(words.className).not.toContain("break-words");
  });

  // TEST_SCENARIO: a rule written elsewhere holds a value and a name the server does not list, and compares a list as one value. The form shows all as stored and says what the last does. Its values of two kinds are not marked, and keeping the rule as it is changes nothing. The owner then drops two conditions and types another value in place of the first, which stays in sight until it is kept. The second rule stays as it was, and is alone once the first is removed.
  it("changes and removes a stored rule the list does not fit", async () => {
    const matchExpressions: ArgumentRule["matchExpressions"] = [
      { key: "method", operator: "In", values: ["old"] },
      { key: "gone", operator: "DoesNotExist" },
      { key: "labels", operator: "NotIn", values: ["x", true] },
    ];
    const second = { matchExpressions, rule: "ask" as const };
    openWith({
      rule: "block",
      when: [{ matchExpressions, rule: "allow" }, second],
    });
    expect(byTestId(`${rules}-0`)).toBeNull();
    await click(`${rules}-toggle`);
    expect(text(`${rules}-0`)).toContain(
      'Allow when method is "old" and gone does not exist and labels is not one of "x", true',
    );
    await edit();
    expect(field("-typed-key", 1).value).toBe("gone");
    expect(field("-operator", 2).value).toBe("NotIn");
    expect(field("-note", 2).textContent).toContain("holds for every call");
    const marked = field("-value-items", 2).querySelector(
      "[aria-invalid=true]",
    );
    expect(marked).toBeNull();
    await keep();
    expect(byTestId("argument-rule-submit")).toBeNull();
    expect(byTestId("grant-tool-access-submit")!.hasAttribute("disabled")).toBe(
      true,
    );
    await edit();
    await press("Remove condition 3");
    await press("Remove condition 2");
    await fill("-value", "new");
    await press('Remove "old"');
    expect(field("-value").value).toBe("new");
    await keep();
    const changed = [{ key: "method", operator: "In", values: ["new"] }];
    expect(await saved()).toEqual({
      rule: "block",
      when: [{ matchExpressions: changed, rule: "allow" }, second],
    });
    await press(`Remove rule 1 of ${tool}`);
    expect(await saved()).toEqual({ rule: "block", when: [second] });
  });

  // TEST_SCENARIO: the owner of a restricted Agent, which gets no Allow, opens the form, closes it, and opens it again. The form waits for the server and offers nothing it read before. This time the server fails, so they type a name, add 2 as text, then make it a number, look at another tab and come back, and the app reads the list again. The form stays as it is while that read runs and after it, and the rule compares the number 2.
  it("reads the arguments at each opening, and not under an open form", async () => {
    open({ ...READ_ONLY, write: "ask" }, SLACK, true);
    await add();
    expect(byTestId("argument-rule-outcome-ask")).not.toBeNull();
    expect(byTestId("argument-rule-outcome-allow")).toBeNull();
    await click("argument-rule-close");
    let answered = (_: unknown) => {};
    server.listArguments = () => new Promise((resolve) => (answered = resolve));
    await add();
    expect(byTestId("argument-rule-loading")).not.toBeNull();
    expect(field("-key")).toBeNull();
    await step(() => answered(Promise.reject(new Error("down"))));
    await fill("-typed-key", "repo");
    await fill("-value", "2");
    await click("argument-expression-0-value-add");
    await fill("-kind", "number");
    const failed = answered;
    await step(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    expect(answered).not.toBe(failed);
    expect(field("-typed-key").value).toBe("repo");
    await step(() => answered(ARGUMENTS));
    expect(field("-typed-key").value).toBe("repo");
    expect(byTestId("argument-rule-unread")).not.toBeNull();
    await keep();
    expect(text(`${rules}-0`)).toContain("Block when repo is 2");
  });
});
