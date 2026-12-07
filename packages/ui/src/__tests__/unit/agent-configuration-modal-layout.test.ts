// @vitest-environment happy-dom
// TEST_OVERVIEW: In the Agent's settings modal, as the design draws it, the section list fills the left column, two lines a row, and scrolls up and down on its own when it does not fit, never sideways; the open section scrolls beside it with room for its bar. The Agent's editable name and avatar are no longer above the list: they head the General section. The scrolling column holds its own side padding and keeps room for its bar, so the bar never sits on the content. On the configuration page the nav keeps its sticky place in the page's own scroll. Every owner sees Interactive chat in navigation and opens its settings, and General shows lifecycle actions without a per-agent idle-sleep setting or Always on label. A viewer who is not the owner gets only the sections they may see: with the list every editor holds, General, People and Schedules. A link to any other section opens General, and General leaves out the blocks whose reads the server would refuse: the model settings and the restart bar ask nothing.
import { EDITOR_SCOPES } from "api-server-api";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type * as AgentConfigSections from "../../modules/sandboxes/components/agent-config-sections.js";
import type { AgentView } from "../../types.js";

const reads = vi.hoisted(() => ({
  processes: vi.fn(() => ({ data: undefined })),
}));

vi.mock("../../store.js", () => ({
  useStore: (select: (s: Record<string, unknown>) => unknown) =>
    select({ openAgentSettings: vi.fn() }),
}));
vi.mock("../../modules/agents/api/mutations.js", () => ({
  useUpdateAgent: () => ({
    mutate: vi.fn(),
    reset: vi.fn(),
    isPending: false,
    error: null,
  }),
}));
vi.mock("../../modules/a2ui/components/chat-form-settings.js", () => ({
  ChatFormSettings: () => createElement("p", null, "CHAT-FORMS-SETTINGS"),
}));
vi.mock("../../modules/environments/api/queries.js", () => ({
  useEnvironmentsEnabled: () => false,
  useEnvironments: () => ({ data: undefined, isLoading: false }),
}));
vi.mock("../../modules/sandboxes/hooks/use-section-summaries.js", () => ({
  useSectionSummaries: () => ({ summaries: {}, warnings: {} }),
}));
vi.mock("../../modules/processes/api/queries.js", () => ({
  useProcesses: reads.processes,
}));
vi.mock("../../modules/processes/components/pending-restart-banner.js", () => ({
  useApplyPendingRestartWithConfirm: () => ({ apply: vi.fn() }),
}));
vi.mock("../../modules/sandboxes/components/sandbox-home-header.js", () => ({
  SandboxHomeHeader: () => createElement("h1", null, "SECTION-HEADER"),
  SandboxIdentity: () => createElement("h2", null, "AGENT-NAME"),
}));
vi.mock(
  "../../modules/sandboxes/components/agent-config-sections.js",
  async (importOriginal) => ({
    ...(await importOriginal<typeof AgentConfigSections>()),
    AgentModelSettingsSection: () => createElement("p", null, "MODEL-SETTINGS"),
  }),
);
vi.mock("../../modules/sandboxes/components/agent-usage-actions.js", () => ({
  AgentUsageActions: () => null,
}));
vi.mock("../../modules/sandboxes/hooks/use-agent-management.js", () => ({
  useAgentManagement: () => ({
    restart: vi.fn(),
    disable: vi.fn(),
    enable: vi.fn(),
    remove: vi.fn(),
    togglingDisabled: false,
    deleting: false,
  }),
}));
vi.mock(
  "../../modules/security-checks/components/security-check-level-setting.js",
  () => ({
    SecurityCheckLevelSetting: () => null,
  }),
);
vi.mock(
  "../../modules/sandboxes/components/sandbox-providers-section.js",
  () => ({
    SandboxProvidersSection: () => createElement("p", null, "PROVIDERS-BODY"),
  }),
);

const { AgentConfiguration } =
  await import("../../modules/sandboxes/components/agent-configuration.js");
const { TooltipProvider } = await import("../../components/ui/tooltip.js");

const agent = {
  requireConnectionAddress: true,
  id: "agent-a",
  name: "Alpha",
  disabled: false,
  env: [],
  access: { role: "owner", editors: [] },
} as unknown as AgentView;

const sharedAgent = {
  ...agent,
  access: {
    role: "editor",
    ownerEmail: "alice@example.com",
    editors: ["bob@example.com"],
    scopes: [...EDITOR_SCOPES],
  },
} as unknown as AgentView;

function renderHtml(
  section: "setup" | "providers" | "chat-forms",
  subject: AgentView = agent,
) {
  return renderToStaticMarkup(
    createElement(
      TooltipProvider,
      null,
      createElement(AgentConfiguration, {
        agent: subject,
        display: { state: "running", powerAction: "restart" } as never,
        section,
        onNavigate: () => {},
        onOpenSession: () => {},
        oauthReturnView: "/sandboxes/agent-a/connections",
      }),
    ),
  );
}

function render(
  section: "setup" | "providers" | "chat-forms",
  subject: AgentView = agent,
) {
  return new DOMParser().parseFromString(
    renderHtml(section, subject),
    "text/html",
  );
}

describe("the settings modal's layout", () => {
  // TEST_SCENARIO: the Agent's editable name and avatar head the General section, and no other section, nor the column with the list, shows them; the section's column scrolls on its own.
  it("puts the Agent's name at the top of General", () => {
    const general = render("setup");
    const identity = general.querySelector(
      '[data-testid="agent-general-identity"]',
    )!;
    expect(identity.textContent).toContain("AGENT-NAME");
    const content = general.querySelector(
      '[data-testid="configure-agent-modal-content"]',
    )!;
    expect(content.contains(identity)).toBe(true);
    expect(content.className).toContain("overflow-y-auto");
    expect(
      general.querySelector('[data-testid="configure-agent-modal-nav"]')!
        .textContent,
    ).not.toContain("AGENT-NAME");
    const providers = render("providers");
    expect(
      providers.querySelector('[data-testid="agent-general-identity"]'),
    ).toBeNull();
    expect(providers.body.textContent).toContain("PROVIDERS-BODY");
  });

  // TEST_SCENARIO: the section list is a scroller of its own that only scrolls up and down, and can shrink below its rows (min-h-0 in a flex column), so a list taller than a short window scrolls instead of clipping the last sections; its bar has a gutter and the list keeps its right padding.
  it("scrolls the section list when it is taller than its column", () => {
    const list = render("setup").querySelector(
      '[data-testid="configure-agent-modal-nav-scroll"]',
    )!;
    const classes = list.className.split(/\s+/);
    expect(classes).toContain("md:overflow-y-auto");
    expect(classes).toContain("overflow-x-hidden");
    expect(classes).toContain("min-h-0");
    expect(classes).toContain("flex-1");
    expect(classes).toContain("md:[scrollbar-gutter:stable]");
    expect(classes).toContain("md:pr-6");
    expect(classes).toContain("min-w-0");
    const column = list.parentElement!;
    expect(column.className).toMatch(/\bflex-col\b/);
    expect(column.className).toMatch(/\bmin-h-0\b/);
  });

  // TEST_SCENARIO: an Agent with a browser lists the design's Browser section after Network access; one without a browser does not.
  it("lists Browser only for an Agent that has a browser", () => {
    const titles = (doc: Document) =>
      [...doc.querySelectorAll('[data-testid="section-nav-item"]')].map(
        (r) => r.querySelector("span span")?.textContent,
      );
    const withBrowser = titles(render("setup"));
    expect(withBrowser).toContain("Browser");
    expect(withBrowser.indexOf("Browser")).toBe(
      withBrowser.indexOf("Network access") + 1,
    );
    (agent as { requireConnectionAddress: boolean }).requireConnectionAddress =
      false;
    expect(titles(render("setup"))).not.toContain("Browser");
    (agent as { requireConnectionAddress: boolean }).requireConnectionAddress =
      true;
  });

  // TEST_SCENARIO: the open section's column keeps its own side padding and a stable gutter, so its bar sits at the modal's edge, never on a card, and appearing never shifts the layout.
  it("keeps the content clear of its scrollbar", () => {
    const content = render("setup").querySelector(
      '[data-testid="configure-agent-modal-content"]',
    )!;
    expect(content.className).toContain("[scrollbar-gutter:stable]");
    expect(content.className).toMatch(/\bpx-5\b/);
    expect(content.className).toMatch(/\bmd:px-8\b/);
  });

  // TEST_SCENARIO: each section is the design's two lines on every row, its title and its summary under it, and never wider than the list; the open row is where the keyboard starts.
  it("draws every section as title and summary", () => {
    const doc = render("providers");
    const rows = [...doc.querySelectorAll('[data-testid="section-nav-item"]')];
    expect(rows.length).toBeGreaterThan(8);
    for (const row of rows) {
      expect(row.className).toMatch(/\bmin-w-0\b/);
      expect(row.querySelectorAll(":scope > span").length).toBe(2);
    }
    const open = rows.find((r) => r.getAttribute("aria-current") === "page")!;
    expect(open.textContent).toContain("Providers");
    expect(open.hasAttribute("data-dialog-noautofocus")).toBe(false);
    for (const row of rows.filter((r) => r !== open))
      expect(row.hasAttribute("data-dialog-noautofocus")).toBe(true);
  });

  // TEST_SCENARIO: an owner who never touched Experimental features finds the Interactive chat section in the navigation, and selecting chat-forms renders ChatFormSettings.
  it("lists Interactive chat for every owner and renders its settings", () => {
    const ownerAgent = {
      ...agent,
      access: { role: "owner", editors: [] },
    } as unknown as AgentView;
    const nav = render("setup", ownerAgent).querySelector(
      '[data-testid="configure-agent-modal-nav"]',
    )!;
    expect(nav.textContent).toContain("Interactive chat");
    expect(renderHtml("chat-forms", ownerAgent)).toContain(
      "CHAT-FORMS-SETTINGS",
    );
  });

  // TEST_SCENARIO: the General section renders its lifecycle actions, Restart agent and Disable agent among them, without offering a per-agent idle timeout or an Always on label, regardless of the agent's hibernationTimeoutMin value.
  it("shows Restart agent and Disable agent on General without an idle-sleep setting or Always on label", () => {
    for (const minutes of [5, 0, 15, 42]) {
      const html = renderHtml("setup", {
        ...agent,
        hibernationTimeoutMin: minutes,
        access: { role: "owner", editors: [] },
      } as unknown as AgentView);
      expect(html).toContain("Restart agent");
      expect(html).toContain("Disable agent");
      expect(html).not.toMatch(/sleep after|idle for/i);
      expect(html).not.toContain("sleep-after-idle");
      expect(html).not.toContain("Always on");
    }
  });
});

describe("the settings of a Shared Agent", () => {
  const navTitles = (doc: Document) =>
    [...doc.querySelectorAll('[data-testid="section-nav-item"]')].map(
      (r) => r.querySelector("span span")?.textContent,
    );

  // TEST_SCENARIO: an editor holds `agent:read` and `schedules:manage`, so the navigation lists General, People and Schedules and no section the server would refuse to read.
  it("lists only the sections the viewer may see", () => {
    expect(navTitles(render("setup", sharedAgent))).toEqual([
      "General",
      "People",
      "Schedules",
    ]);
    expect(navTitles(render("setup")).length).toBeGreaterThan(8);
  });

  // TEST_SCENARIO: an old link or a stale request for Providers reaches an editor who may not see it; the first section they may see, General, opens in its place, and the Providers body is never rendered.
  it("opens General in place of a section the viewer may not see", () => {
    const doc = render("providers", sharedAgent);
    expect(doc.body.textContent).not.toContain("PROVIDERS-BODY");
    expect(
      doc.querySelector('[data-testid="agent-general-identity"]'),
    ).not.toBeNull();
    const open = doc.querySelector(
      '[data-testid="section-nav-item"][aria-current="page"]',
    )!;
    expect(open.textContent).toContain("General");
  });

  // TEST_SCENARIO: General for an editor without `settings:read` and `backgroundWork:read` shows no model settings and no restart bar, and the Agent's processes are never asked for; the owner still gets both.
  it("leaves out the blocks of General the viewer may not read", () => {
    reads.processes.mockClear();
    expect(renderHtml("setup", sharedAgent)).not.toContain("MODEL-SETTINGS");
    expect(reads.processes).not.toHaveBeenCalled();

    expect(renderHtml("setup")).toContain("MODEL-SETTINGS");
    expect(reads.processes).toHaveBeenCalled();
  });
});
