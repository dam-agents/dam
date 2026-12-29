// @vitest-environment happy-dom
// TEST_OVERVIEW: The Tool access dialog for one Agent on one MCP connection, titled with the connection. It asks one choice: Read only, Ask before changes, Allow everything, or Custom. The first three reset every tool; Custom lists the tools, reads first, each with Allow, Ask or Block. It opens on Custom when any tool has another rule than its preset, also a tool the tool list does not name. A Restricted Agent cannot pick Allow everything. Save sends the Agent's whole access for that one grant. The menu reads the tool list again. Under Custom, under a tool, the owner adds, changes and removes rules for some of its calls: conditions on the call's arguments, and what such a call gets; an access with such rules opens on Custom, and a preset clears them. The arguments are read from the MCP server each time that form opens and do not change under it; where the server says none, the owner types the names.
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
  {
    connection = SLACK,
    restricted = false,
  }: { connection?: ConnectionView; restricted?: boolean } = {},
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

  // TEST_SCENARIO: the owner blocks updates of an issue. The form asks for an argument first and for values once one is named. They type a name, go back to the list, and pick one argument and then another: nothing filled in for the earlier ones is left, and a value they untick is out. The rule shows in words under the tool, and Save sends it.
  it("adds a rule picked from what the server lists", async () => {
    open({ ...READ_ONLY, write: "ask" });
    choose("custom");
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
    const matchExpressions = [
      { key: "method", operator: "In", values: ["update"] },
      { key: "flags", operator: "AnyIn", values: [true] },
    ];
    const when = [{ matchExpressions, rule: "block" }];
    expect(await saved()).toEqual({ when });
  });

  // TEST_SCENARIO: a tool with a rule for some calls opens the dialog on Custom with that rule under it; picking a preset clears it with every other tool's rule.
  it("opens on Custom for a rule for some calls, and a preset clears it", async () => {
    const matchExpressions: ArgumentRule["matchExpressions"] = [
      { key: "method", operator: "Exists" },
    ];
    openWith({ when: [{ matchExpressions, rule: "block" }] });
    expect(chosen()).toEqual(["Custom"]);
    expect(byTestId(`${rules}-toggle`)).not.toBeNull();
    choose("ask-before-changes");
    expect(byTestId(rules)).toBeNull();
    expect(await saved()).toBeUndefined();
  });

  // TEST_SCENARIO: the owner blocks calls whose title is empty. Add is off in an empty field for a number, and on for a text: Enter there adds nothing, Add adds the empty text, and Save sends it.
  it("adds the empty text as a value", async () => {
    open({ ...READ_ONLY, write: "ask" });
    choose("custom");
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
    open({ ...READ_ONLY, write: "ask" }, { restricted: true });
    choose("custom");
    await add();
    const outcome = byTestId("argument-rule-outcome") as HTMLSelectElement;
    expect([...outcome.options].map((o) => o.value)).toEqual(["ask", "block"]);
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
