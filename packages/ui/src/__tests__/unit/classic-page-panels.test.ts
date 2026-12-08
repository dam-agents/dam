// @vitest-environment happy-dom
// TEST_OVERVIEW: The current layout's right edge: the approvals bell sits in the page's own corner and opens Approvals as a drawer over the page instead of a column beside it. The drawer follows approvalsOpen, so the same store flag opens it from the corner and from a phone's top bar, and closing it clears it.
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({
  approvalsOpen: false,
  setApprovalsOpen: (open: boolean) => {
    fake.approvalsOpen = open;
  },
}));

vi.mock("../../store.js", () => ({
  useStore: (select: (s: unknown) => unknown) =>
    select({
      approvalsOpen: fake.approvalsOpen,
      setApprovalsOpen: fake.setApprovalsOpen,
    }),
}));
vi.mock("../../modules/home/components/approvals-panel.js", async () => {
  const { createElement } = await import("react");
  return {
    ApprovalsDrawer: ({ onClose }: { onClose: () => void }) =>
      createElement("button", {
        "data-testid": "approvals-drawer",
        onClick: onClose,
      }),
  };
});
vi.mock(
  "../../modules/sessions/components/approvals-bell-button.js",
  async () => {
    const { createElement } = await import("react");
    return {
      ApprovalsBellButton: () =>
        createElement("div", { "data-testid": "panel-buttons" }),
    };
  },
);

const { ClassicPageActions, ClassicPagePanels } =
  await import("../../modules/platform/components/classic-page-panels.js");

function rendered(node: ReturnType<typeof createElement>): HTMLElement {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  act(() => root.render(node));
  return container;
}

beforeEach(() => {
  fake.approvalsOpen = false;
});

// TEST_SCENARIO: the page's corner holds the bell in the page's own row, so a user reaches Approvals from the page and the bell never covers its actions.
it("puts the bell in the page's own row", () => {
  const container = rendered(createElement(ClassicPageActions));
  const buttons = container.querySelector('[data-testid="panel-buttons"]');
  const row = container.firstElementChild;
  expect(buttons).not.toBeNull();
  expect(row?.contains(buttons!)).toBe(true);
  expect(row?.className).toContain("sticky");
});

// TEST_SCENARIO: approvalsOpen opens the approvals drawer, and closing it clears the flag.
it("opens the approvals drawer when approvalsOpen is true", () => {
  fake.approvalsOpen = true;
  const container = rendered(createElement(ClassicPagePanels));
  const drawer = container.querySelector('[data-testid="approvals-drawer"]');
  expect(drawer).not.toBeNull();
  act(() => (drawer as HTMLElement).click());
  expect(fake.approvalsOpen).toBe(false);
});

// TEST_SCENARIO: when approvalsOpen is false, no overlay draws.
it("draws nothing when approvalsOpen is false", () => {
  fake.approvalsOpen = false;
  const container = rendered(createElement(ClassicPagePanels));
  expect(container.innerHTML).toBe("");
});
