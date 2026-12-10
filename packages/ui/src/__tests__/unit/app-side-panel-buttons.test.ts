// @vitest-environment happy-dom
// TEST_OVERVIEW: The Notifications bell button shows a warning badge while items wait, hides it at zero, caps it at 9+, and toggles approvalsOpen; the Getting started artifact task on Home hands the newest Agent a starting line without opening the Artifacts page.
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({
  view: "home",
  agents: [] as { id: string; createdAt: string }[],
  waitingApprovals: 0,
  approvalsOpen: false,
  setView: vi.fn(),
  setApprovalsOpen: vi.fn((open: boolean) => {
    fake.approvalsOpen = open;
  }),
  appendNewSessionDraft: vi.fn(),
  selectAgent: vi.fn(),
}));

vi.mock("../../store.js", () => ({
  useStore: (select: (s: unknown) => unknown) =>
    select({
      view: fake.view,
      approvalsOpen: fake.approvalsOpen,
      setView: fake.setView,
      setApprovalsOpen: fake.setApprovalsOpen,
      setAgentSection: () => {},
      setMobileScreen: () => {},
      appendNewSessionDraft: fake.appendNewSessionDraft,
      selectAgent: fake.selectAgent,
      leaveChatContext: (run: () => void) => run(),
    }),
}));
vi.mock("../../modules/home/api/queries.js", () => ({
  useAttention: () => ({ data: { costReviews: [] } }),
}));
vi.mock("../../modules/home/hooks/use-waiting-approvals.js", () => ({
  useWaitingApprovals: () => Array.from({ length: fake.waitingApprovals }),
}));
vi.mock("../../modules/home/hooks/use-default-model-notices.js", () => ({
  useDefaultModelNotices: () => ({ waiting: [] }),
}));
vi.mock("../../modules/home/hooks/use-outage-alerts.js", () => ({
  useOutageAlerts: () => ({ waiting: [] }),
}));
vi.mock("../../modules/home/hooks/use-owner-question-notices.js", () => ({
  useOwnerQuestionNotices: () => ({ waiting: [] }),
}));
vi.mock("../../modules/home/hooks/use-security-check-notices.js", () => ({
  useSecurityCheckNotices: () => ({ waiting: [] }),
}));
vi.mock("../../modules/agents/api/queries.js", () => ({
  useAgentsList: () => fake.agents,
}));
vi.mock("../../modules/agents/hooks/use-create-default-agent.js", () => ({
  useCreateDefaultAgent: () => ({}),
}));

const { TooltipProvider } = await import("../../components/ui/tooltip.js");
const { ApprovalsBellButton } =
  await import("../../modules/sessions/components/approvals-bell-button.js");

beforeEach(() => {
  vi.clearAllMocks();
  fake.agents = [];
  fake.waitingApprovals = 0;
  fake.approvalsOpen = false;
});

it("TEST_SCENARIO: the Notifications bell shows a warning badge while items wait, hides it at zero, and caps it at 9+", () => {
  const render = () =>
    renderToStaticMarkup(
      createElement(TooltipProvider, null, createElement(ApprovalsBellButton)),
    );

  fake.waitingApprovals = 0;
  const zeroHtml = render();
  expect(zeroHtml).toContain('data-testid="side-panel-tab-approvals"');
  expect(zeroHtml).not.toContain("side-panel-badge-approvals");
  expect(zeroHtml).toContain('aria-label="Notifications"');

  fake.waitingApprovals = 3;
  const waitingHtml = render();
  expect(waitingHtml).toMatch(
    /class="[^"]*bg-warning[^"]*"[^>]*data-testid="side-panel-badge-approvals"[^>]*>3<\/span>/,
  );
  expect(waitingHtml).toContain('aria-label="Notifications, 3 need you"');

  fake.waitingApprovals = 12;
  const cappedHtml = render();
  expect(cappedHtml).toMatch(
    /data-testid="side-panel-badge-approvals"[^>]*>9\+<\/span>/,
  );
  expect(cappedHtml).toContain('aria-label="Notifications, 12 need you"');
});

it("TEST_SCENARIO: the non-chat bell stays unpressed and opens approvals, while the chat bell reflects and toggles approvalsOpen", () => {
  fake.approvalsOpen = true;
  const nonChatHtml = renderToStaticMarkup(
    createElement(TooltipProvider, null, createElement(ApprovalsBellButton)),
  );
  expect(nonChatHtml).toContain('aria-pressed="false"');

  const chatHtml = renderToStaticMarkup(
    createElement(
      TooltipProvider,
      null,
      createElement(ApprovalsBellButton, { showActive: true }),
    ),
  );
  expect(chatHtml).toContain('aria-pressed="true"');

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  act(() =>
    root.render(
      createElement(
        TooltipProvider,
        null,
        createElement(ApprovalsBellButton, { showActive: true }),
      ),
    ),
  );
  const button = container.querySelector<HTMLButtonElement>(
    '[data-testid="side-panel-tab-approvals"]',
  )!;
  act(() => button.click());
  expect(fake.setApprovalsOpen).toHaveBeenCalledWith(false);
  act(() => root.unmount());
  container.remove();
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
  expect(fake.setApprovalsOpen).not.toHaveBeenCalled();
});
