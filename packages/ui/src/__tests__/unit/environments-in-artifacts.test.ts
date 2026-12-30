// @vitest-environment happy-dom
// TEST_OVERVIEW: The owner finds Environments in the Artifacts list, as they find artifacts: an Environments group above the folders, with a row for each Environment that names it, says whether it runs, when it is deleted or that it is kept, and whether it is kept awake, which its menu turns on and off, names its agent where the list spans agents, and links each address in a new tab. In an agent's chat the list starts on that agent's Environments; a search narrows them by name; with none to show there is no group. An Environment's Share dialog says who opens it through its agent, counted and never listed, and edits only the people of that one Environment. The agent's page keeps only the agent's Environment members and links to the Artifacts list.
import type { EnvironmentView } from "api-server-api";
import { act, createElement, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "../../components/ui/tooltip.js";

const state = vi.hoisted(() => ({
  lookup: null as null | ((id: string) => Promise<unknown>),
  agentMembers: [] as string[],
  agentMemberAgents: [] as {
    agentId: string;
    name: string;
    ownerName: string | null;
    lastOpenedAt: string | null;
  }[],
  role: "owner" as "owner" | "editor",
  saveMembers: [] as unknown[],
  extended: [] as unknown[],
  awake: [] as unknown[],
  openedInPanel: [] as [string, string][],
}));

vi.mock("../../modules/environments/hooks/use-open-app-in-panel.js", () => ({
  useOpenAppInPanel: () => (agentId: string, url: string) =>
    void state.openedInPanel.push([agentId, url]),
}));

vi.mock("../../modules/environments/api/mutations.js", () => ({
  useDeleteEnvironment: () => ({ mutate: vi.fn(), isPending: false }),
  useSetEnvironmentAwake: () => ({
    mutate: (input: unknown) => state.awake.push(input),
    isPending: false,
  }),
  useUpdateEnvironment: () => ({
    mutate: (input: unknown) => state.extended.push(input),
    isPending: false,
  }),
  useSetEnvironmentMembers: () => ({
    mutate: (input: unknown) => state.saveMembers.push(input),
    isPending: false,
  }),
  useSetAgentEnvironmentMembers: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("../../modules/environments/api/queries.js", () => ({
  useLookupAgent: () => (id: string) => state.lookup!(id),
  useAgentEnvironmentMembers: () => ({
    data: { emails: state.agentMembers, agents: state.agentMemberAgents },
    isError: false,
  }),
}));
vi.mock("../../modules/agents/api/queries.js", () => {
  const agents = [
    {
      id: "agent-dev",
      name: "dev",
      get access() {
        return {
          role: state.role,
          editors: ["ed@example.com"],
          permissions: [],
        };
      },
    },
    {
      id: "agent-qa",
      name: "qa",
      access: { role: "owner", editors: [], permissions: [] },
    },
  ];
  return {
    useAgentsList: () => agents,
    useAgent: (id: string) =>
      id === "agent-shared"
        ? { id, name: "shared-vault" }
        : (agents.find((a) => a.id === id) ?? null),
  };
});
vi.mock("../../modules/agents/components/avatar/agent-avatar.js", () => ({
  AgentAvatar: () => null,
}));
vi.mock("../../store.js", () => ({
  useStore: (select: (s: Record<string, unknown>) => unknown) =>
    select({
      showConfirm: vi.fn(),
      selectAgent: vi.fn(),
      setView: vi.fn(),
      navigateToSandboxHome: vi.fn(),
    }),
}));

const {
  visibleEnvironments,
  environmentStateLabel,
  sharedThroughAgent,
  appLifetime,
  appAudience,
} = await import("../../modules/environments/lib/environment-list.js");
const { EnvironmentsGroup } =
  await import("../../modules/environments/components/environments-group.js");
const { EnvironmentShareDialog, ownMembersPhrase } =
  await import("../../modules/environments/components/environment-share-dialog.js");
const { EnvironmentExpiryDialog } =
  await import("../../modules/environments/components/environment-expiry-dialog.js");
const { AgentEnvironmentsSection } =
  await import("../../modules/environments/components/agent-environment-members.js");

function environment(
  name: string,
  owningAgentId: string,
  extra: Partial<EnvironmentView> = {},
): EnvironmentView {
  return {
    id: `agent-${name}`,
    owningAgentId,
    name,
    endpoints: [
      { name: "app", port: 4444, url: `https://app-${name}.env.example.com` },
      { name: "auth", port: 8080, url: `https://auth-${name}.env.example.com` },
    ],
    members: [],
    memberAgents: [],
    agentMemberCount: 0,
    expiresAt: new Date(Date.now() + 3 * 86_400_000).toISOString(),
    idleTimeoutMin: 60,
    createdAt: new Date().toISOString(),
    state: "running",
    panelOnly: false,
    ...extra,
  };
}

const demo = environment("demo-1", "agent-dev");
const other = environment("other", "agent-qa", { state: "hibernated" });

const html = (element: Parameters<typeof renderToStaticMarkup>[0]) =>
  new DOMParser().parseFromString(
    renderToStaticMarkup(createElement(TooltipProvider, null, element)),
    "text/html",
  );

let root: ReturnType<typeof createRoot> | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

// UNIT_BOUNDARY_DESCRIPTION: a dialog mounted in the page, since a Modal portals out and the server renderer draws no portal.
function mount(element: ReactElement): Document {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  act(() => root!.render(createElement(TooltipProvider, null, element)));
  return document;
}

function renderGroup(environments: EnvironmentView[], showAgent = true) {
  return html(
    createElement(EnvironmentsGroup, {
      environments,
      showAgent,
      collapsed: false,
      onToggle: vi.fn(),
    }),
  );
}

describe("a Restricted Agent's App in the Artifacts list", () => {
  // TEST_SCENARIO: a Restricted Agent's App is shown in its Agent's browser panel alone, so its row opens the panel on the address and never a tab of the person's own browser, says where it is seen in place of who it is shared with, and offers no Share.
  it("opens in the agent's browser panel and cannot be shared alone", () => {
    const vault = environment("vault-1", "agent-dev", { panelOnly: true });
    const doc = mount(
      createElement(EnvironmentsGroup, {
        environments: [vault],
        showAgent: true,
        collapsed: false,
        onToggle: vi.fn(),
      }),
    );
    const row = doc.querySelector('[data-testid="environment-row"]')!;
    expect(
      row.querySelector('[data-testid="environment-panel-only"]')?.textContent,
    ).toBe("In the agent's browser");
    expect(row.querySelector('button[aria-haspopup="dialog"]')).toBeNull();

    const link = row.querySelector<HTMLAnchorElement>(
      '[data-testid="environment-link"]',
    )!;
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    act(() => void link.dispatchEvent(click));
    expect(click.defaultPrevented).toBe(true);
    expect(state.openedInPanel).toEqual([
      ["agent-dev", "https://app-vault-1.env.example.com"],
    ]);
  });

  // TEST_SCENARIO: an editor sees the App of an Agent shared with them to look at: the row names that Agent, which is not among the person's own, and has no menu of changes.
  it("names a shared agent on its editor's row, with no menu", () => {
    const doc = renderGroup([
      environment("vault-2", "agent-shared", {
        panelOnly: true,
        viewOnly: true,
      }),
    ]);
    const row = doc.querySelector('[data-testid="environment-row"]')!;
    expect(row.textContent).toContain("shared-vault");
    expect(row.querySelector('[data-testid="environment-actions"]')).toBeNull();
  });
});

describe("Environments in the Artifacts list", () => {
  // TEST_SCENARIO: AC-1 — each Environment is a row of the Environments group, with its name, whether it runs, its agent, and a link per address that opens a new tab.
  it("shows a row per Environment with its state, agent and link", () => {
    const doc = renderGroup([demo, other]);

    const rows = [...doc.querySelectorAll('[data-testid="environment-row"]')];
    expect(rows.map((r) => r.getAttribute("data-environment"))).toEqual([
      "demo-1",
      "other",
    ]);
    expect(
      rows.map(
        (r) =>
          r.querySelector('[data-testid="environment-state"]')?.textContent,
      ),
    ).toEqual(["Running", "Idle"]);
    expect(rows[0]!.textContent).toContain("dev");
    expect(rows[1]!.textContent).toContain("qa");
    const links = [
      ...rows[0]!.querySelectorAll('[data-testid="environment-link"]'),
    ];
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      "https://app-demo-1.env.example.com",
      "https://auth-demo-1.env.example.com",
    ]);
    for (const a of links) expect(a.getAttribute("target")).toBe("_blank");
  });

  // TEST_SCENARIO: #6230 — a row with four addresses keeps its name, state and deletion chip on the first line and shows every address, by name, on a line under it. The line is open when the list opens; the row's chevron hides it and shows it again, its tooltip says which, and the row's menu lists no address.
  it("shows four addresses under the row, and folds them with the chevron", () => {
    const names = ["app", "keycloak", "share", "content"];
    const busy = environment("busy", "agent-dev", {
      endpoints: names.map((name, i) => ({
        name,
        port: 4000 + i,
        url: `https://${name}-busy.env.example.com`,
      })),
    });
    const doc = mount(
      createElement(EnvironmentsGroup, {
        environments: [busy],
        showAgent: true,
        collapsed: false,
        onToggle: vi.fn(),
      }),
    );
    const row = doc.querySelector('[data-testid="environment-row"]')!;
    const toggle = () =>
      row.querySelector('[data-testid="environment-addresses-toggle"]')!;
    const addresses = () =>
      row.querySelector('[data-testid="environment-addresses"]');
    const press = () =>
      act(() => {
        toggle().dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
    const tooltipOnFocus = () => {
      act(() => (toggle() as HTMLElement).blur());
      act(() => (toggle() as HTMLElement).focus());
      return doc.querySelector('[role="tooltip"]')?.textContent;
    };

    expect(row.textContent).toContain("busy");
    expect(
      [...row.querySelectorAll('[data-testid="environment-link"]')].every(
        (link) => addresses()!.contains(link),
      ),
    ).toBe(true);
    const links = [
      ...addresses()!.querySelectorAll<HTMLAnchorElement>(
        '[data-testid="environment-link"]',
      ),
    ];
    expect(
      links.map((a) => [
        a.textContent,
        a.getAttribute("href"),
        a.getAttribute("aria-label"),
        a.getAttribute("target"),
      ]),
    ).toEqual(
      names.map((name) => [
        name,
        `https://${name}-busy.env.example.com`,
        `Open ${name} of busy`,
        "_blank",
      ]),
    );
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    expect(toggle().getAttribute("aria-label")).toBe(
      "Hide the addresses of busy",
    );
    expect(tooltipOnFocus()).toBe("Hide addresses");

    press();
    expect(addresses()).toBeNull();
    expect(row.querySelector('[data-testid="environment-link"]')).toBeNull();
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    expect(toggle().getAttribute("aria-label")).toBe(
      "Show the addresses of busy",
    );
    expect(tooltipOnFocus()).toBe("Show addresses");

    press();
    expect(
      addresses()!.querySelectorAll('[data-testid="environment-link"]'),
    ).toHaveLength(4);

    act(() => {
      row
        .querySelector('[data-testid="environment-actions"]')!
        .dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    });
    expect(
      [...doc.querySelectorAll('[role="menuitem"]')].map((e) => e.textContent),
    ).toEqual([
      "Share",
      "Publish",
      "Set expiration",
      "Rename",
      "Keep awake",
      "Delete App",
    ]);
  });

  // TEST_SCENARIO: #7554 — a card with one address makes its name the link, opening in a new tab, with no chevron; a card with no address has no link, no chevron and no line under it.
  it("keeps one address on the row, and adds nothing for none", () => {
    const single = environment("single", "agent-dev", {
      endpoints: [
        { name: "app", port: 4444, url: "https://app-single.env.example.com" },
      ],
    });
    const bare = environment("bare", "agent-dev", { endpoints: [] });
    const rows = [
      ...renderGroup([single, bare]).querySelectorAll(
        '[data-testid="environment-row"]',
      ),
    ];
    const count = (row: Element, testId: string) =>
      row.querySelectorAll(`[data-testid="${testId}"]`).length;

    expect(count(rows[0]!, "environment-link")).toBe(1);
    const link = rows[0]!.querySelector<HTMLAnchorElement>(
      '[data-testid="environment-link"]',
    )!;
    expect([link.textContent, link.getAttribute("target")]).toEqual([
      "single",
      "_blank",
    ]);
    expect(count(rows[1]!, "environment-link")).toBe(0);
    for (const row of rows) {
      expect(count(row, "environment-addresses-toggle")).toBe(0);
      expect(count(row, "environment-addresses")).toBe(0);
    }
  });

  // TEST_SCENARIO: AC-2 — in one agent's chat, scoped to that agent, the group shows only its Environments, and names no agent.
  it("shows only the chat's agent's Environments in its chat", () => {
    const shown = visibleEnvironments([demo, other], {
      agentId: "agent-dev",
      term: "",
    });
    expect(shown.map((e) => e.name)).toEqual(["demo-1"]);
    expect(
      renderGroup(shown, false).querySelector('[aria-label="Open dev"]'),
    ).toBeNull();
  });

  // TEST_SCENARIO: AC-4 — a search finds Environments by name, as it finds artifacts by title.
  it("finds Environments by name", () => {
    expect(
      visibleEnvironments([demo, other], { agentId: null, term: "demo" }).map(
        (e) => e.name,
      ),
    ).toEqual(["demo-1"]);
  });

  // TEST_SCENARIO: AC-3 — with no Environment to show, the list draws no group at all.
  it("has no group when there are none", () => {
    expect(visibleEnvironments([], { agentId: null, term: "" })).toEqual([]);
  });

  // TEST_SCENARIO: #6318 AC-1 — an Environment kept with no expiry says in its row that it is Published, where a dated one says Preview and the days it has left.
  it("says a row with no expiry is Published, and a dated one a Preview", () => {
    const kept = environment("kept", "agent-dev", { expiresAt: null });
    const rows = [
      ...renderGroup([demo, kept]).querySelectorAll(
        '[data-testid="environment-row"]',
      ),
    ];

    const published = '[aria-label="Published — kept until deleted"]';
    expect(rows[0]!.querySelector(published)).toBeNull();
    expect(
      rows[0]!.querySelector('[data-testid="environment-preview"]')
        ?.textContent,
    ).toMatch(/^Preview.*Expires in 3 days$/);
    expect(rows[1]!.querySelector(published)?.textContent).toBe("Published");
    expect(
      rows[1]!.querySelector('[data-testid="environment-preview"]'),
    ).toBeNull();
  });

  // TEST_SCENARIO: #6878 — a Preview's menu publishes it, which keeps it with no expiry; a Published one's menu offers no Publish, only an expiry that makes it a Preview again.
  it("publishes a Preview from its menu, and offers no Publish once published", () => {
    state.extended = [];
    const kept = environment("kept", "agent-dev", { expiresAt: null });
    const doc = mount(
      createElement(EnvironmentsGroup, {
        environments: [demo, kept],
        showAgent: true,
        collapsed: false,
        onToggle: vi.fn(),
      }),
    );
    const rows = [...doc.querySelectorAll('[data-testid="environment-row"]')];
    const menuOf = (row: Element) => {
      act(() => {
        row
          .querySelector('[data-testid="environment-actions"]')!
          .dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      });
      return [...doc.querySelectorAll('[role="menuitem"]')];
    };

    const publish = menuOf(rows[0]!).find((e) => e.textContent === "Publish")!;
    act(() => {
      publish.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(state.extended).toEqual([{ id: demo.id, expiresAt: "never" }]);

    const items = menuOf(rows[1]!).map((e) => e.textContent);
    expect(items).not.toContain("Publish");
    expect(items).toContain("Set expiration");
  });

  // TEST_SCENARIO: #6318 AC-3 — an Environment that never sleeps says in its row that it is kept awake, and its menu lets it sleep again; one that sleeps offers to keep it awake instead.
  it("shows a kept-awake row and lets it sleep again from its menu", () => {
    state.awake = [];
    const awake = environment("mcp", "agent-dev", { idleTimeoutMin: "never" });
    const doc = mount(
      createElement(EnvironmentsGroup, {
        environments: [demo, awake],
        showAgent: true,
        collapsed: false,
        onToggle: vi.fn(),
      }),
    );
    const rows = [...doc.querySelectorAll('[data-testid="environment-row"]')];
    const label = '[aria-label="Kept awake — it never sleeps"]';
    expect(rows[0]!.querySelector(label)).toBeNull();
    expect(rows[1]!.querySelector(label)?.textContent).toBe("awake");

    const choose = (row: Element, item: string) => {
      act(() => {
        row
          .querySelector('[data-testid="environment-actions"]')!
          .dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      });
      const entry = [...doc.querySelectorAll('[role="menuitem"]')].find(
        (e) => e.textContent === item,
      )!;
      act(() => {
        entry.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
    };
    choose(rows[1]!, "Let it sleep when idle");
    choose(rows[0]!, "Keep awake");

    expect(state.awake).toEqual([
      { id: awake.id, awake: false },
      { id: demo.id, awake: true },
    ]);
  });

  // TEST_SCENARIO: a machine starting, stopped for idleness or in any other state reads as one of four words, so the badge never shows a raw state.
  it("names the state in plain words", () => {
    expect(
      ["running", "starting", "hibernated", "error"].map(environmentStateLabel),
    ).toEqual(["Running", "Starting", "Idle", "Not running"]);
  });

  // TEST_SCENARIO: #7554 — a card says how long a Preview has left in the largest whole unit, rounded up, and marks the last day; a card with no expiry is Published.
  it("says the time a Preview has left, and none for a Published one", () => {
    const now = Date.parse("2026-01-01T00:00:00Z");
    const at = (ms: number) => new Date(now + ms).toISOString();
    expect(
      [
        at(3 * 86_400_000),
        at(86_400_000 + 1),
        at(5 * 3_600_000 - 1),
        at(3_600_000),
        at(90_000),
        at(-1),
        null,
      ].map((expiresAt) => appLifetime(expiresAt, now)),
    ).toEqual([
      { state: "Preview", left: "Expires in 3 days", soon: false },
      { state: "Preview", left: "Expires in 2 days", soon: false },
      { state: "Preview", left: "Expires in 5 hours", soon: true },
      { state: "Preview", left: "Expires in 1 hour", soon: true },
      { state: "Preview", left: "Expires in 2 minutes", soon: true },
      { state: "Preview", left: "Expires in 1 minute", soon: true },
      { state: "Published" },
    ]);
  });

  // TEST_SCENARIO: #7554 — a card says Private when nobody but the owner and the agent's editors may open it, and otherwise counts the people, through the agent too, and the agents.
  it("counts who may open an App", () => {
    const audience = (
      members: string[],
      agentMemberCount: number,
      agents: number,
    ) =>
      appAudience({
        members,
        agentMemberCount,
        memberAgents: Array.from({ length: agents }, () => ({})),
      });
    expect([
      audience([], 0, 0),
      audience(["a@example.com"], 0, 0),
      audience(["a@example.com"], 2, 1),
      audience([], 0, 2),
    ]).toEqual([
      { shared: false, label: "Private" },
      { shared: true, label: "1 person" },
      { shared: true, label: "3 people, 1 agent" },
      { shared: true, label: "2 agents" },
    ]);
  });
});

describe("an Environment's Share dialog", () => {
  // TEST_SCENARIO: AC-8 — with two Environment members on the agent's page and one editor, the dialog says the Environment is open to the agent's editors and 2 people from the agent, and lists no person of its own.
  it("summarises who is in through the agent and lists only its own people", () => {
    const doc = mount(
      createElement(EnvironmentShareDialog, {
        environment: { ...demo, agentMemberCount: 2 },
        onClose: vi.fn(),
      }),
    );

    expect(
      doc.querySelector('[data-testid="environment-shared-through-agent"]')
        ?.textContent,
    ).toContain("Open to you, dev's editors and 2 people from dev.");
    expect(doc.querySelector('[data-testid="viewer-list"]')).toBeNull();
    expect(doc.body.textContent).not.toContain("ed@example.com");
  });

  // TEST_SCENARIO: #6318 — the Share dialog of an Environment kept with no expiry, and kept awake, says both, and a dated one that sleeps says neither.
  it("says an Environment is kept, and kept awake", () => {
    const dated = mount(
      createElement(EnvironmentShareDialog, {
        environment: demo,
        onClose: vi.fn(),
      }),
    );
    expect(dated.querySelector('[data-testid="environment-kept"]')).toBeNull();
    expect(
      dated.querySelector('[data-testid="environment-kept-awake"]'),
    ).toBeNull();
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";

    const kept = mount(
      createElement(EnvironmentShareDialog, {
        environment: { ...demo, expiresAt: null, idleTimeoutMin: "never" },
        onClose: vi.fn(),
      }),
    );
    expect(
      kept.querySelector('[data-testid="environment-kept"]')?.textContent,
    ).toBe("Published: kept until you or dev delete it.");
    expect(
      kept.querySelector('[data-testid="environment-kept-awake"]')?.textContent,
    ).toContain("Kept awake — it never sleeps");
  });

  // TEST_SCENARIO: the people the owner added to this one Environment are listed one by one, beside the count from the agent.
  it("lists the Environment's own members", () => {
    const doc = mount(
      createElement(EnvironmentShareDialog, {
        environment: { ...demo, members: ["guest@example.com"] },
        onClose: vi.fn(),
      }),
    );

    expect(
      doc.querySelector('[data-testid="viewer-list"]')?.textContent,
    ).toContain("guest@example.com");
  });

  // TEST_SCENARIO: a member added elsewhere while the dialog is open shows up in it at the next poll, and Save stays off, so a Save cannot drop that member unseen.
  it("follows the members the list polls while it is open", () => {
    const onClose = vi.fn();
    const doc = mount(
      createElement(EnvironmentShareDialog, { environment: demo, onClose }),
    );
    act(() =>
      root!.render(
        createElement(
          TooltipProvider,
          null,
          createElement(EnvironmentShareDialog, {
            environment: { ...demo, members: ["late@example.com"] },
            onClose,
          }),
        ),
      ),
    );

    expect(
      doc.querySelector('[data-testid="viewer-list"]')?.textContent,
    ).toContain("late@example.com");
    const save = [...doc.querySelectorAll("button")].find(
      (b) => b.textContent === "Save",
    );
    expect(save?.disabled).toBe(true);
  });

  // TEST_SCENARIO: the owner removes a member while someone else adds another; Save sends the polled list with the removal applied, so the person added elsewhere stays.
  it("keeps a member added elsewhere through the owner's Save", () => {
    state.saveMembers = [];
    const onClose = vi.fn();
    const render = (members: string[]) =>
      createElement(
        TooltipProvider,
        null,
        createElement(EnvironmentShareDialog, {
          environment: { ...demo, members },
          onClose,
        }),
      );
    const doc = mount(
      createElement(EnvironmentShareDialog, {
        environment: { ...demo, members: ["old@example.com"] },
        onClose,
      }),
    );
    act(() =>
      (
        doc.querySelector(
          '[aria-label="Remove old@example.com"]',
        ) as HTMLButtonElement
      ).click(),
    );
    act(() => root!.render(render(["old@example.com", "late@example.com"])));
    act(() =>
      [...doc.querySelectorAll("button")]
        .find((b) => b.textContent === "Save")!
        .click(),
    );

    expect(state.saveMembers).toEqual([
      { id: demo.id, emails: ["late@example.com"], agentIds: [] },
    ]);
  });

  // TEST_SCENARIO: an agent the owner added by id is listed by name, with whose agent it is and when it last opened the Environment, marked as an agent; Save sends its id beside the people.
  it("lists the agents that may open it, and saves their ids", () => {
    state.saveMembers = [];
    const opened = new Date(Date.now() - 2 * 3_600_000).toISOString();
    const doc = mount(
      createElement(EnvironmentShareDialog, {
        environment: {
          ...demo,
          memberAgents: [
            {
              agentId: "agent-qa1",
              name: "qa",
              ownerName: "Bob",
              lastOpenedAt: opened,
            },
          ],
        },
        onClose: vi.fn(),
      }),
    );
    const list = doc.querySelector(
      '[data-testid="agent-member-list"]',
    )?.textContent;
    expect(list).toContain("Agent");
    expect(list).toContain("qa · Bob");
    expect(list).toContain("Last opened 2h");
    act(() =>
      (
        doc.querySelector('[aria-label="Remove qa"]') as HTMLButtonElement
      ).click(),
    );
    act(() =>
      [...doc.querySelectorAll("button")]
        .find((b) => b.textContent === "Save")!
        .click(),
    );
    expect(state.saveMembers).toEqual([
      { id: demo.id, emails: [], agentIds: [] },
    ]);
  });

  // TEST_SCENARIO: someone else adds an agent while the owner's dialog is open. It shows up at the next poll and stays through the owner's Save, as a person added elsewhere does.
  it("keeps an agent added elsewhere through the owner's Save", () => {
    state.saveMembers = [];
    const onClose = vi.fn();
    const bob = {
      agentId: "agent-bob",
      name: "bob",
      ownerName: "Bob",
      lastOpenedAt: null,
    };
    const carol = {
      agentId: "agent-carol",
      name: "carol",
      ownerName: "Carol",
      lastOpenedAt: null,
    };
    const render = (memberAgents: (typeof bob)[]) =>
      createElement(
        TooltipProvider,
        null,
        createElement(EnvironmentShareDialog, {
          environment: { ...demo, memberAgents },
          onClose,
        }),
      );
    const doc = mount(
      createElement(EnvironmentShareDialog, {
        environment: { ...demo, memberAgents: [bob] },
        onClose,
      }),
    );
    act(() =>
      (
        doc.querySelector('[aria-label="Remove bob"]') as HTMLButtonElement
      ).click(),
    );
    act(() => root!.render(render([bob, carol])));
    expect(
      doc.querySelector('[data-testid="agent-member-list"]')?.textContent,
    ).toContain("carol");
    act(() =>
      [...doc.querySelectorAll("button")]
        .find((b) => b.textContent === "Save")!
        .click(),
    );
    expect(state.saveMembers).toEqual([
      { id: demo.id, emails: [], agentIds: ["agent-carol"] },
    ]);
  });

  // TEST_SCENARIO: the owner adds an agent by id and, while its lookup is still running, removes another. When the lookup lands the new agent is added and the removed one stays removed.
  it("applies a lookup that lands after another edit to the list as it stands", async () => {
    state.saveMembers = [];
    let land: (v: unknown) => void = () => {};
    state.lookup = () => new Promise((resolve) => (land = resolve));
    const bob = {
      agentId: "agent-bob",
      name: "bob",
      ownerName: "Bob",
      lastOpenedAt: null,
    };
    const doc = mount(
      createElement(EnvironmentShareDialog, {
        environment: { ...demo, memberAgents: [bob] },
        onClose: vi.fn(),
      }),
    );
    const input = doc.querySelector(
      '[data-testid="agent-member-input"]',
    ) as HTMLInputElement;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!;
      setter.call(input, "agent-qa1");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() =>
      [...doc.querySelectorAll("button")]
        .find(
          (b) =>
            b.textContent?.trim() === "Add" &&
            b.closest('[data-testid="agent-members"]'),
        )!
        .click(),
    );
    act(() =>
      (
        doc.querySelector('[aria-label="Remove bob"]') as HTMLButtonElement
      ).click(),
    );
    await act(async () => {
      land({ found: true, agentId: "agent-qa1", name: "qa", ownerName: "Ann" });
      await Promise.resolve();
    });
    const list =
      doc.querySelector('[data-testid="agent-member-list"]')?.textContent ?? "";
    expect(list).toContain("qa · Ann");
    expect(list).not.toContain("bob");
    act(() =>
      [...doc.querySelectorAll("button")]
        .find((b) => b.textContent === "Save")!
        .click(),
    );
    expect(state.saveMembers).toEqual([
      { id: demo.id, emails: [], agentIds: ["agent-qa1"] },
    ]);
  });

  // TEST_SCENARIO: the toast after a save counts the Environment's own people and agents apart, so an Environment shared only with an agent never reads as shared with nobody.
  it("counts its own people and agents in the toast", () => {
    expect(ownMembersPhrase(0, 0)).toBe("nobody of its own may open");
    expect(ownMembersPhrase(0, 1)).toBe("1 agent of its own may open");
    expect(ownMembersPhrase(2, 1)).toBe(
      "2 people and 1 agent of its own may open",
    );
  });

  // TEST_SCENARIO: the summary names only the parts that open it, joined as a sentence.
  it("words the summary for each mix of editors and members", () => {
    const say = (editorCount: number, agentMemberCount: number) =>
      sharedThroughAgent({ agentName: "dev", editorCount, agentMemberCount });
    expect(say(0, 0)).toBe("Open to you.");
    expect(say(1, 0)).toBe("Open to you and dev's editors.");
    expect(say(0, 1)).toBe("Open to you and 1 person from dev.");
  });
});

describe("the agent's page", () => {
  // TEST_SCENARIO: the person types an agent id on the agent's page but has not added it. Save stays off and the page says why, so a Save never drops what was typed.
  it("holds Save while an agent id is typed but not added", () => {
    state.agentMembers = ["a@example.com"];
    const doc = mount(
      createElement(AgentEnvironmentsSection, {
        agentId: "agent-dev",
        header: () => null,
      }),
    );
    act(() =>
      (
        doc.querySelector(
          '[aria-label="Remove a@example.com"]',
        ) as HTMLButtonElement
      ).click(),
    );
    const input = doc.querySelector(
      '[data-testid="agent-member-input"]',
    ) as HTMLInputElement;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!;
      setter.call(input, "agent-qa1");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const save = [...doc.querySelectorAll("button")].find(
      (b) => b.textContent === "Save",
    );
    expect(save?.disabled).toBe(true);
    expect(doc.body.textContent).toContain(
      "Add what you typed to its list or clear it before saving.",
    );
  });

  // TEST_SCENARIO: the person edits the list, types an agent id they never add, and presses Cancel. Both the edits and the typed text go, so the page is back to the list as saved.
  it("clears typed text with the edits on Cancel", () => {
    state.agentMembers = ["a@example.com"];
    const doc = mount(
      createElement(AgentEnvironmentsSection, {
        agentId: "agent-dev",
        header: () => null,
      }),
    );
    act(() =>
      (
        doc.querySelector(
          '[aria-label="Remove a@example.com"]',
        ) as HTMLButtonElement
      ).click(),
    );
    const input = doc.querySelector(
      '[data-testid="agent-member-input"]',
    ) as HTMLInputElement;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!;
      setter.call(input, "agent-qa1");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() =>
      [...doc.querySelectorAll("button")]
        .find((b) => b.textContent === "Cancel")!
        .click(),
    );
    expect(
      (
        doc.querySelector(
          '[data-testid="agent-member-input"]',
        ) as HTMLInputElement
      ).value,
    ).toBe("");
    expect(
      doc.querySelector('[data-testid="viewer-list"]')?.textContent,
    ).toContain("a@example.com");
  });

  // TEST_SCENARIO: while an agent id is being looked up, its field takes no more typing, so the lookup's result never clears text typed meanwhile.
  it("locks the agent id field while its lookup runs", () => {
    state.lookup = () => new Promise(() => {});
    const doc = mount(
      createElement(AgentEnvironmentsSection, {
        agentId: "agent-dev",
        header: () => null,
      }),
    );
    const input = doc.querySelector(
      '[data-testid="agent-member-input"]',
    ) as HTMLInputElement;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!;
      setter.call(input, "agent-qa1");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() =>
      [...doc.querySelectorAll("button")]
        .find(
          (b) =>
            b.textContent?.trim() === "Add" &&
            b.closest('[data-testid="agent-members"]'),
        )!
        .click(),
    );
    expect(input.disabled).toBe(true);
  });

  // TEST_SCENARIO: AC-5 — the agent's page shows its Environment members and a link to the Artifacts list, and no row for an Environment.
  it("keeps only the agent's members and links to Artifacts", () => {
    state.agentMembers = ["reviewer@example.com", "qa@example.com"];
    const doc = html(
      createElement(AgentEnvironmentsSection, {
        agentId: "agent-dev",
        header: () => null,
      }),
    );

    expect(doc.querySelector('[data-testid="viewer-list"]')?.textContent).toBe(
      "reviewer@example.comqa@example.com",
    );
    expect(doc.body.textContent).toContain("2 / 100 people on the list");
    expect(
      doc.querySelector('[data-testid="environments-in-artifacts"]')
        ?.textContent,
    ).toContain("Artifacts");
    expect(doc.querySelector('[data-testid="environment-row"]')).toBeNull();
  });

  // TEST_SCENARIO: an editor has no Artifacts list of the owner's, so the section says the owner manages each Environment instead of linking to an empty list.
  it("tells an editor who manages the Environments", () => {
    state.role = "editor";
    const doc = html(
      createElement(AgentEnvironmentsSection, {
        agentId: "agent-dev",
        header: () => null,
      }),
    );
    state.role = "owner";

    expect(
      doc.querySelector('[data-testid="environments-in-artifacts"]'),
    ).toBeNull();
    expect(
      doc.querySelector('[data-testid="environments-with-owner"]')?.textContent,
    ).toContain("owner");
  });
});

describe("an Environment's expiry", () => {
  // TEST_SCENARIO: #6318 AC-1 — the owner opens an Environment's delete-after control and picks "Publish — keep until deleted"; the text then says it is kept, not deleted on a date, and Save asks for no expiry, where before the control could only move the date.
  it("offers Publish, says what it does, and saves no expiry", () => {
    state.extended = [];
    const doc = mount(
      createElement(EnvironmentExpiryDialog, {
        environment: demo,
        onClose: vi.fn(),
      }),
    );
    const select = doc.querySelector("select")!;
    expect([...select.options].map((o) => o.textContent)).toContain(
      "Publish — keep until deleted",
    );
    const consequence = () =>
      doc.querySelector('[data-testid="expiry-consequence"]')!.textContent;
    expect(consequence()).toMatch(/deleted on that date/);

    act(() => {
      select.value = "never";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(consequence()).toMatch(
      /published: it is kept until you or the agent delete it/,
    );
    expect(consequence()).not.toMatch(/deleted on/);
    act(() => {
      [...doc.querySelectorAll("button")]
        .find((b) => b.textContent === "Save")!
        .click();
    });

    expect(state.extended).toEqual([{ id: demo.id, expiresAt: "never" }]);
  });

  // TEST_SCENARIO: an Environment already kept with no expiry opens on "Publish — keep until deleted", with no current date to keep, and a date the owner picks gives it an expiry again.
  it("opens a Published one on Publish, and gives it a date again", () => {
    state.extended = [];
    const doc = mount(
      createElement(EnvironmentExpiryDialog, {
        environment: environment("kept", "agent-dev", { expiresAt: null }),
        onClose: vi.fn(),
      }),
    );
    const select = doc.querySelector("select")!;
    expect(select.value).toBe("never");
    expect([...select.options].map((o) => o.value)).not.toContain("keep");

    act(() => {
      select.value = "7";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    act(() => {
      [...doc.querySelectorAll("button")]
        .find((b) => b.textContent === "Save")!
        .click();
    });

    expect(state.extended).toHaveLength(1);
    expect((state.extended[0] as { expiresAt: string }).expiresAt).not.toBe(
      "never",
    );
  });
});
