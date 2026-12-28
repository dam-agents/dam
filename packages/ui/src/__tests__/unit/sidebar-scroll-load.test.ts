// @vitest-environment happy-dom
// TEST_OVERVIEW: An Agent's Sessions in the sidebar load page by page while the end of the list is in sight, with no click, and stop at the list's end. A page that failed is asked for again after ten seconds. While few Sessions match a filter, at most five pages load in a row, then the list offers Keep looking. A sleeping Agent is asked for nothing. The list names the filter and offers to clear it, and an open Session the filter would hide is marked as open.
import { createElement } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({
  list: {} as Record<string, unknown>,
  setFilter: vi.fn(),
  filter: null as unknown,
}));

vi.mock("../../modules/sessions/lib/agent-session-filters.js", async () => {
  const { defaultActivityFilters } =
    await import("../../modules/home/lib/activity-filter.js");
  return {
    useAgentSessionFilter: () =>
      (fake.filter ??= {
        ...defaultActivityFilters(),
        channelTypes: new Set(["chat"]),
      }),
    setAgentSessionFilter: fake.setFilter,
  };
});

vi.mock("../../modules/sessions/api/session-pins.js", () => ({
  useSessionPins: () => ({ pins: [], pinnedKeys: new Set() }),
  useSessionPinActions: () => ({ pin: () => {}, unpin: () => {} }),
  refetchSessionPins: () => {},
}));
vi.mock("../../store.js", () => ({
  useStore: (select: (s: unknown) => unknown) =>
    select({ deleteSession: () => {}, showConfirm: async () => false }),
}));
vi.mock("../../modules/agents/hooks/use-act-when-awake.js", () => ({
  useActWhenAwake: () => () => {},
}));
vi.mock("../../modules/agents/api/queries.js", () => ({
  useAgentRunState: () => "running",
  useAgent: () => null,
}));
vi.mock("../../modules/features/api/queries.js", () => ({
  useFeatures: () => ({ data: {} }),
  useInstallCapabilities: () => ({ data: {} }),
}));
vi.mock("../../modules/sessions/hooks/use-open-session.js", () => ({
  useOpenSession: () => () => {},
}));
vi.mock("../../modules/sessions/api/queries.js", () => ({
  prefetchSessionHistory: () => {},
  provisionalSessionView: (s: unknown) => s,
  attentionItemOfSession: (s: unknown) => s,
  useListedRepositories: () => () => undefined,
}));
vi.mock("../../modules/telemetry/api/download-export.js", () => ({
  downloadTelemetryExport: () => {},
}));
vi.mock("../../modules/sessions/components/rename-session-dialog.js", () => ({
  RenameSessionDialog: () => null,
}));
vi.mock("../../modules/sessions/components/session-row.js", () => ({
  SessionRow: ({
    session,
    outsideFilter,
  }: {
    session: { sessionId: string };
    outsideFilter?: boolean;
  }) =>
    createElement(
      "div",
      {
        "data-session-id": session.sessionId,
        "data-outside-filter": outsideFilter ? "true" : undefined,
      },
      createElement("button", { "data-row-main": "" }, session.sessionId),
    ),
}));
vi.mock("../../modules/sessions/hooks/use-agent-session-list.js", () => ({
  useAgentSessionList: () => fake.list,
}));

const { SidebarAgentSessions } =
  await import("../../modules/sessions/components/sidebar-agent-sessions.js");

const session = (n: number) => ({
  agentId: "a-1",
  sessionId: `s${n}`,
  updatedAt: new Date(Date.UTC(2026, 9, 1, 0, 60 - n)).toISOString(),
});
const sessions = (count: number) =>
  Array.from({ length: count }, (_, i) => session(i + 1));

function setList(over: Record<string, unknown>) {
  fake.list = {
    sessions: [],
    rowState: () => ({ active: false }),
    operable: true,
    answerable: true,
    loading: false,
    provisional: false,
    failed: false,
    retrying: false,
    retry: () => {},
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPageFailed: false,
    fetchNextPage: async () => {},
    ...over,
  };
}

let endInSight = true;
vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
vi.stubGlobal(
  "IntersectionObserver",
  class {
    constructor(private seen: (records: unknown[]) => void) {}
    observe() {
      this.seen([{ isIntersecting: endInSight }]);
    }
    disconnect() {}
  },
);

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const props = { agentId: "a-1" };

function mount() {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  const render = () =>
    act(() => root.render(createElement(SidebarAgentSessions, props as never)));
  render();
  return render;
}

const shown = () =>
  [...container.querySelectorAll("[data-session-id]")].map((el) =>
    el.getAttribute("data-session-id"),
  );
const keepLooking = () =>
  container.querySelector<HTMLButtonElement>(
    "[data-testid='sidebar-agent-sessions-more']",
  );

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  fake.filter = null;
  endInSight = true;
  vi.useRealTimers();
});

function loadPage(render: () => void, over: Record<string, unknown>) {
  setList({ ...over, isFetchingNextPage: true });
  render();
  setList(over);
  render();
}

// TEST_SCENARIO: every listed Session shows at once; the next page loads only when the end comes in sight, and none loads once the list has ended.
it("loads the next page at the end of the list and stops at the last one", () => {
  const fetchNextPage = vi.fn(async () => {});
  endInSight = false;
  setList({ sessions: sessions(12), hasNextPage: true, fetchNextPage });
  const render = mount();
  expect(shown()).toHaveLength(12);
  expect(fetchNextPage).not.toHaveBeenCalled();

  endInSight = true;
  loadPage(render, {
    sessions: sessions(12),
    hasNextPage: true,
    fetchNextPage,
  });
  expect(fetchNextPage).toHaveBeenCalledTimes(1);

  loadPage(render, { sessions: sessions(20), fetchNextPage });
  expect(shown()).toHaveLength(20);
  expect(fetchNextPage).toHaveBeenCalledTimes(1);
  expect(keepLooking()).toBeNull();
});

// TEST_SCENARIO: no Session matches page after page; five pages load while the list says it is looking, then it stops and offers Keep looking, which goes on.
it("loads at most five pages in a row, then offers Keep looking", async () => {
  const fetchNextPage = vi.fn(async () => {});
  const none = { sessions: [], hasNextPage: true, fetchNextPage };
  setList(none);
  const render = mount();
  expect(keepLooking()?.textContent).toContain("Looking for more…");
  for (let page = 1; page < 8; page++) loadPage(render, none);
  expect(fetchNextPage).toHaveBeenCalledTimes(5);
  expect(keepLooking()?.textContent).toBe("Keep looking");
  expect(container.textContent).toContain("None of the latest sessions match.");

  await act(async () => keepLooking()?.click());
  expect(fetchNextPage).toHaveBeenCalledTimes(6);
});

// TEST_SCENARIO: the fifth page in a row pushes the end out of sight; the count starts again, so the next scroll to the end loads a page and the list offers no Keep looking.
it("starts the count again once the end is out of sight", () => {
  const fetchNextPage = vi.fn(async () => {});
  const none = { sessions: [], hasNextPage: true, fetchNextPage };
  setList(none);
  const render = mount();
  for (let page = 1; page < 5; page++) loadPage(render, none);
  expect(fetchNextPage).toHaveBeenCalledTimes(5);

  endInSight = false;
  const filled = { sessions: sessions(20), hasNextPage: true, fetchNextPage };
  loadPage(render, filled);
  expect(keepLooking()?.textContent).not.toBe("Keep looking");

  endInSight = true;
  loadPage(render, filled);
  expect(fetchNextPage).toHaveBeenCalledTimes(6);
});

// TEST_SCENARIO: a page fails; the list offers no Retry and asks again by itself after ten seconds.
it("asks again by itself after a failed page", () => {
  vi.useFakeTimers();
  const fetchNextPage = vi.fn(async () => {});
  setList({
    sessions: sessions(5),
    hasNextPage: true,
    fetchNextPageFailed: true,
    fetchNextPage,
  });
  mount();
  expect(container.textContent).not.toContain("Retry");
  act(() => vi.advanceTimersByTime(9_000));
  expect(fetchNextPage).not.toHaveBeenCalled();
  act(() => vi.advanceTimersByTime(1_000));
  expect(fetchNextPage).toHaveBeenCalledTimes(1);
});

// TEST_SCENARIO: the Agent sleeps while older Sessions remain; nothing is asked, and the list says why it ends here.
it("asks a sleeping Agent for nothing", () => {
  const fetchNextPage = vi.fn(async () => {});
  setList({
    sessions: sessions(5),
    hasNextPage: true,
    answerable: false,
    fetchNextPage,
  });
  mount();
  expect(fetchNextPage).not.toHaveBeenCalled();
  expect(container.textContent).toContain("once the agent is awake");
});

// TEST_SCENARIO: a filter is on; the list names it and Clear filter sets the Agent's filter back to the default.
it("names the filter and clears it", async () => {
  setList({ sessions: sessions(2) });
  mount();
  expect(
    container.querySelector("[data-testid='sidebar-agent-filter-note']")
      ?.textContent,
  ).toContain("Filtered: Chat");
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>(
        "[data-testid='sidebar-agent-filter-clear']",
      )
      ?.click(),
  );
  expect(fake.setFilter).toHaveBeenCalledWith(
    "a-1",
    expect.objectContaining({ state: "any" }),
  );
  expect(fake.setFilter.mock.calls[0]![1].channelTypes.size).toBe(5);
});

// TEST_SCENARIO: the open Session is a Slack thread, which the Chat filter hides; it stays in the list, marked as outside the filter, while matching rows are not marked.
it("keeps the open Session and marks it outside the filter", () => {
  const slack = { ...session(9), type: "channel_slack", mode: "chat" };
  setList({
    sessions: [session(1), slack],
    rowState: (s: { sessionId: string }) => ({ active: s.sessionId === "s9" }),
  });
  mount();
  expect(shown()).toEqual(["s1", "s9"]);
  const marked = [
    ...container.querySelectorAll("[data-outside-filter='true']"),
  ].map((el) => el.getAttribute("data-session-id"));
  expect(marked).toEqual(["s9"]);
});
