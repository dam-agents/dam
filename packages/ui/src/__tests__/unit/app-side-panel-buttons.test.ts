// @vitest-environment happy-dom
// TEST_OVERVIEW: On a phone, the top bar of a page outside an Agent's chat holds the side panel's buttons. No such page has an Artifacts button: Artifacts is the Artifacts page's, and the Getting started artifact task hands the newest Agent a starting line in its chat.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({
  view: "home",
  agents: [] as { id: string; createdAt: string }[],
  badges: {} as Record<
    string,
    { count: number; label: string; tone?: "warning" | "neutral" }
  >,
  openSidePanel: vi.fn(),
  setView: vi.fn(),
  setSidePanelTab: vi.fn(),
  appendNewSessionDraft: vi.fn(),
  selectAgent: vi.fn(),
}));

vi.mock("../../store.js", () => ({
  useStore: (select: (s: unknown) => unknown) =>
    select({
      view: fake.view,
      setView: fake.setView,
      setSidePanelTab: fake.setSidePanelTab,
      setAgentSection: () => {},
      setMobileScreen: () => {},
      appendNewSessionDraft: fake.appendNewSessionDraft,
      selectAgent: fake.selectAgent,
      leaveChatContext: (run: () => void) => run(),
    }),
}));
vi.mock("@/hooks/use-is-desktop", () => ({ useIsDesktop: () => false }));
vi.mock("../../modules/sessions/hooks/use-app-side-panel-tabs.js", () => ({
  useAppSidePanelTabs: () => ({ badges: fake.badges }),
}));
vi.mock("../../modules/sessions/hooks/use-open-side-panel.js", () => ({
  useOpenSidePanel: () => fake.openSidePanel,
}));
vi.mock("../../modules/agents/api/queries.js", () => ({
  useAgentsList: () => fake.agents,
}));
vi.mock("../../modules/agents/hooks/use-create-default-agent.js", () => ({
  useCreateDefaultAgent: () => ({}),
}));
vi.mock("../../modules/artifacts/api/queries.js", () => ({
  useArtifacts: () => ({ data: [] }),
}));

const { TooltipProvider } = await import("../../components/ui/tooltip.js");
const { AppSidePanelButtons } =
  await import("../../modules/sessions/components/app-side-panel.js");

function buttons(view: string, withArtifacts: boolean): string[] {
  fake.view = view;
  const html = renderToStaticMarkup(
    createElement(
      TooltipProvider,
      null,
      createElement(AppSidePanelButtons, { withArtifacts }),
    ),
  );
  return [...html.matchAll(/data-testid="side-panel-tab-([a-z-]+)"/g)].map(
    (m) => m[1]!,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  fake.agents = [];
  fake.badges = {};
});

it("TEST_SCENARIO: a page outside the chat, Home or Settings, shows only Approvals on a phone: Artifacts is the Artifacts page's, and the chat's top bar keeps its own", () => {
  expect(buttons("home", true)).toEqual(["approvals"]);
  expect(buttons("settings", true)).toEqual(["approvals"]);
  expect(buttons("home", false)).toEqual(["approvals"]);
});

it("TEST_SCENARIO: the Approvals button shows a warning badge while items wait, hides it at zero, and caps it at 9+", () => {
  const render = () =>
    renderToStaticMarkup(
      createElement(
        TooltipProvider,
        null,
        createElement(AppSidePanelButtons, {}),
      ),
    );

  fake.badges = {
    approvals: { count: 0, label: "Approvals, 0 need you", tone: "warning" },
  };
  const zeroHtml = render();
  expect(zeroHtml).not.toContain("side-panel-badge-approvals");
  expect(zeroHtml).toContain('aria-label="Approvals"');

  fake.badges = {
    approvals: { count: 3, label: "Approvals, 3 need you", tone: "warning" },
  };
  const waitingHtml = render();
  expect(waitingHtml).toMatch(
    /class="[^"]*bg-warning[^"]*"[^>]*data-testid="side-panel-badge-approvals"[^>]*>3<\/span>/,
  );
  expect(waitingHtml).toContain('aria-label="Approvals, 3 need you"');

  fake.badges = {
    approvals: { count: 12, label: "Approvals, 12 need you", tone: "warning" },
  };
  const cappedHtml = render();
  expect(cappedHtml).toMatch(
    /data-testid="side-panel-badge-approvals"[^>]*>9\+<\/span>/,
  );
  expect(cappedHtml).toContain('aria-label="Approvals, 12 need you"');
});

it("TEST_SCENARIO: the Getting started artifact task on Home hands the newest Agent a starting line, and does not open the Artifacts page", async () => {
  fake.view = "home";
  fake.agents = [{ id: "a1", createdAt: "2026-11-01T00:00:00.000Z" }];
  const { useStartTask } =
    await import("../../modules/getting-started/hooks/use-start-task.js");
  let start: ((task: "create-artifact") => Promise<void>) | undefined;
  renderToStaticMarkup(
    createElement(() => {
      start = useStartTask();
      return null;
    }),
  );
  await start!("create-artifact");
  expect(fake.appendNewSessionDraft).toHaveBeenCalledWith(
    "a1",
    expect.stringContaining("Make me a one-page artifact about"),
  );
  expect(fake.setView).not.toHaveBeenCalled();
  expect(fake.setSidePanelTab).not.toHaveBeenCalled();
});
