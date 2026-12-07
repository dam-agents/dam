// TEST_OVERVIEW: The command palette lists, for what the app holds now, the pages, settings tabs, approvals and each agent's sessions, configuration sections and management tasks, each named "agent <name>: …" and allowed by the scopes the person holds on that agent; it leaves out a command that would go where the person already is.
import { EDITOR_SCOPES, type Scope, SessionMode } from "api-server-api";
import { describe, expect, it, vi } from "vitest";

import { buildCommands } from "../../modules/command-palette/lib/commands.js";
import type {
  PaletteActions,
  PaletteInput,
} from "../../modules/command-palette/lib/palette-command.js";
import type { AgentView } from "../../types.js";

const owned = (id: string, name: string, over: Partial<AgentView> = {}) =>
  ({
    id,
    name,
    avatar: null,
    state: "running",
    overBudget: false,
    requireConnectionAddress: true,
    webSearchControl: false,
    access: { role: "owner", editors: [] },
    ...over,
  }) as unknown as AgentView;

const shared = (id: string, name: string, scopes: Scope[]) =>
  owned(id, name, {
    access: { role: "editor", ownerEmail: "o@x", editors: [], scopes },
  });

const alice = owned("alice", "Alice");
const bob = owned("bob", "Bob");

function input(over: Partial<PaletteInput> = {}): PaletteInput {
  return {
    route: {
      view: "home",
      agentId: null,
      section: null,
      sessionId: null,
      settingsTab: null,
    },
    agents: [alice, bob],
    ownAgents: [alice, bob],
    restarting: new Map(),
    sessions: [
      {
        agentId: "alice",
        sessionId: "s1",
        title: "Fix login",
        mode: SessionMode.Chat,
        activityAt: 2,
      },
      {
        agentId: "alice",
        sessionId: "s2",
        title: null,
        mode: SessionMode.Chat,
        activityAt: 1,
      },
      {
        agentId: "bob",
        sessionId: "s3",
        title: "Report",
        mode: SessionMode.Chat,
        activityAt: 3,
      },
    ],
    openSession: null,
    artifacts: [{ id: "a1", title: "Dashboard", agentId: "alice" }],
    kits: [],
    settingsTabs: [
      { value: "account", label: "Account" },
      { value: "providers", label: "Providers" },
    ],
    sections: [
      { section: "setup", title: "General" },
      { section: "providers", title: "Providers" },
      { section: "people", title: "People" },
    ],
    channels: {},
    browserOpen: null,
    changesOpen: null,
    theme: "system",
    approvalsOpen: false,
    checklist: null,
    pendingApprovals: [],
    brandShort: "dam",
    docsUrl: "https://docs.example.com/",
    ...over,
  };
}

const actions = () =>
  new Proxy({} as Record<string, ReturnType<typeof vi.fn>>, {
    get: (spies, key: string) => (spies[key] ??= vi.fn()),
  }) as unknown as PaletteActions & Record<string, ReturnType<typeof vi.fn>>;

const titles = (i: PaletteInput, act = actions()) =>
  buildCommands(i, act).map((c) => `${c.prefix}${c.label}`);

describe("agent commands", () => {
  // TEST_SCENARIO: with Alice's settings open on Providers in her chat, Alice's Providers command is gone (she is there) and Bob's carries the same action key the cross-agent boost reads.
  it("leaves out the open section and keys the same section of other agents", () => {
    const i = input({
      route: {
        view: "chat",
        agentId: "alice",
        section: "providers",
        sessionId: null,
        settingsTab: null,
      },
    });
    const list = buildCommands(i, actions());
    const names = list.map((c) => `${c.prefix}${c.label}`);
    expect(names).not.toContain("agent Alice: configure Providers");
    expect(names).toContain("agent Alice: configure General");
    expect(list.find((c) => c.label === "configure Providers")).toMatchObject({
      agentId: "bob",
      action: "configure:providers",
    });
  });

  // TEST_SCENARIO: a session row names its agent and its title, or the short id when it has no title; the session open in the chat is not offered again, but can be renamed and deleted.
  it("lists sessions and the open session's tasks", () => {
    const names = titles(
      input({
        route: {
          view: "chat",
          agentId: "alice",
          section: null,
          sessionId: "s1",
          settingsTab: null,
        },
        openSession: {
          sessionId: "s1",
          agentId: "alice",
          title: "Fix login",
        } as never,
        browserOpen: false,
        changesOpen: true,
      }),
    );
    expect(names).not.toContain("agent Alice: session “Fix login”");
    expect(names).toContain("agent Alice: session “(no title · s2)”");
    expect(names).toContain("agent Bob: session “Report”");
    expect(names).toContain("agent Alice: rename session “Fix login”");
    expect(names).toContain("agent Alice: delete session “Fix login”");
    expect(names).toContain("agent Alice: toggle browser");
    expect(names).toContain("agent Alice: toggle changes");
    expect(names).not.toContain("agent Bob: toggle browser");
  });

  // TEST_SCENARIO: an editor who may not delete, restart or open sessions sees none of those, sees no locked section, and may leave the agent.
  it("follows the person's scopes on a shared agent", () => {
    const carol = shared("carol", "Carol", [
      "agent:read",
      "connections:manage",
    ]);
    const names = titles(input({ agents: [carol], ownAgents: [] }));
    const carols = names.filter((n) => n.startsWith("agent Carol: "));
    expect(carols).toEqual([
      "agent Carol: configure Providers",
      "agent Carol: leave",
    ]);
  });

  // TEST_SCENARIO: a section is offered only when the person may see it. `spendLimits:manage` changes something in Providers, but without `connections:read` the server refuses that section's read, so it is not offered; with the list every editor holds, Schedules is the one section offered.
  it("offers no section the person may not see on a shared agent", () => {
    const sections = [
      { section: "providers" as const, title: "Providers" },
      { section: "schedules" as const, title: "Schedules" },
    ];
    const dave = shared("dave", "Dave", ["agent:read", "spendLimits:manage"]);
    const erin = shared("erin", "Erin", [...EDITOR_SCOPES]);
    const names = titles(
      input({ agents: [dave, erin], ownAgents: [], sections }),
    );
    expect(names.filter((n) => n.startsWith("agent Dave: "))).toEqual([
      "agent Dave: leave",
    ]);
    expect(names.filter((n) => n.startsWith("agent Erin: "))).toEqual([
      "agent Erin: configure Schedules",
      "agent Erin: leave",
    ]);
  });

  // TEST_SCENARIO: an agent stopped for idleness offers no wake, since opening it wakes it, and no restart.
  it("offers lifecycle tasks by the agent's state", () => {
    const sleepy = owned("z", "Zed", { state: "hibernated" });
    const names = titles(input({ agents: [sleepy], ownAgents: [sleepy] }));
    expect(names).not.toContain("agent Zed: wake");
    expect(names).not.toContain("agent Zed: restart");
  });

  // TEST_SCENARIO: right after a restart is clicked the server still reports the old state, so it is not offered again until the app stops showing the agent as restarting.
  it("offers no second restart while one is settling", () => {
    const names = titles(
      input({
        agents: [alice],
        ownAgents: [alice],
        restarting: new Map([["alice", {}]]),
      }),
    );
    expect(names).not.toContain("agent Alice: restart");
  });

  // TEST_SCENARIO: delete is marked destructive and only runs through the action that holds the confirmation.
  it("routes delete through the confirming action", () => {
    const act = actions();
    const del = buildCommands(input(), act).find(
      (c) => c.id === "agent:alice:delete",
    )!;
    expect(del.destructive).toBe(true);
    expect(del.perform.kind).toBe("run");
    if (del.perform.kind === "run") del.perform.run();
    expect(act.deleteAgent).toHaveBeenCalledWith(alice);
  });

  // TEST_SCENARIO: rename asks for the new name in the palette, starting from the current one.
  it("asks for the new name", () => {
    const act = actions();
    const rename = buildCommands(input(), act).find(
      (c) => c.id === "agent:bob:rename",
    )!;
    expect(rename.perform).toMatchObject({ kind: "input", initial: "Bob" });
    if (rename.perform.kind === "input") rename.perform.submit("Robert");
    expect(act.renameAgent).toHaveBeenCalledWith(bob, "Robert");
  });
});

describe("global commands", () => {
  // TEST_SCENARIO: the page, settings tab and theme the person is on are not offered.
  it("leaves out where the person already is", () => {
    const names = titles(
      input({
        route: {
          view: "settings",
          agentId: null,
          section: null,
          sessionId: null,
          settingsTab: "providers",
        },
        theme: "dark",
      }),
    );
    expect(names).toContain("go to Home");
    expect(names).toContain("settings: Account");
    expect(names).not.toContain("settings: Providers");
    expect(names).not.toContain("theme: dark");
    expect(names).toContain("theme: light");
  });

  // TEST_SCENARIO: deny all appears only while requests wait, and the approvals toggle names what it will do.
  it("offers deny all only with waiting requests", () => {
    expect(titles(input())).not.toContain("approvals: deny all");
    const pending = [{ id: "p", status: "pending", type: "egress" }] as never;
    const names = titles(
      input({ pendingApprovals: pending, approvalsOpen: true }),
    );
    expect(names).toContain("approvals: deny all");
    expect(names).toContain("approvals: close panel");
  });

  // TEST_SCENARIO: while the Get started checklist has tasks left, the palette opens it from its pill, or closes it when open; once every task is done it offers nothing.
  it("opens and closes the Get started checklist", () => {
    const act = actions();
    const find = (checklist: PaletteInput["checklist"]) =>
      buildCommands(input({ checklist }), act).find(
        (c) => c.id === "get-started:checklist",
      );
    expect(find(null)).toBeUndefined();
    const open = find("closed")!;
    expect(`${open.prefix}${open.label}`).toBe("get started: open checklist");
    if (open.perform.kind === "run") open.perform.run();
    expect(act.setChecklistOpen).toHaveBeenLastCalledWith(true);
    const close = find("open")!;
    expect(close.label).toBe("close checklist");
    if (close.perform.kind === "run") close.perform.run();
    expect(act.setChecklistOpen).toHaveBeenLastCalledWith(false);
  });

  // TEST_SCENARIO: open documentation opens the install's documentation site, the chart's links.docs value; an install that sets it empty gets no such command, rather than one that opens nothing.
  it("opens the install's documentation, and only when it has one", () => {
    const act = actions();
    const docs = buildCommands(input(), act).find((c) => c.id === "go:docs")!;
    expect(docs.label).toBe("open documentation");
    if (docs.perform.kind === "run") docs.perform.run();
    expect(act.openDocs).toHaveBeenCalledWith("https://docs.example.com/");
    expect(titles(input({ docsUrl: null }))).not.toContain(
      "open documentation",
    );
  });

  // TEST_SCENARIO: an artifact carries its agent, so the artifacts of the open agent rank closer.
  it("ties artifacts to their agent", () => {
    const artifact = buildCommands(input(), actions()).find(
      (c) => c.id === "artifact:a1",
    );
    expect(artifact).toMatchObject({
      label: "artifact “Dashboard”",
      agentId: "alice",
    });
  });
});
