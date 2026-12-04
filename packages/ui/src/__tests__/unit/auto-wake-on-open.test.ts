// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";

import { useAutoWakeOnOpen } from "../../modules/agents/hooks/use-auto-wake-on-open.js";
import { useAutoWakeOnSidebarOpen } from "../../modules/agents/hooks/use-auto-wake-on-sidebar-open.js";
import {
  nextAutoWake,
  nextOpenWake,
  NO_OPEN_WAKE,
} from "../../modules/agents/lib/auto-wake.js";
import { useStore } from "../../store.js";
import type { AgentView } from "../../types.js";

// TEST_OVERVIEW: opening a sleeping agent's sidebar session list wakes it once per open, and a wake already running counts as that open's wake. A sidebar open lasts until its row closes, so a sidebar that mounts again does not wake the agent again. Re-renders and list refetches in the same open do not wake it again, leaving and reopening does, and an agent over its budget, disabled or already awake is not woken. A view open on the agent (its chat, a page that needs it running) wakes it each time it finds it asleep, once per sleep, and retries a failed start only once per open.

const wake = vi.hoisted(() => vi.fn());
vi.mock("../../modules/agents/api/queries.js", () => ({
  useAgent: (id: string | null) =>
    id === "a1"
      ? { id: "a1", state: "hibernated", overBudget: false, disabled: false }
      : null,
}));
vi.mock("../../modules/agents/hooks/use-wake-agent.js", () => ({
  useWakeAgent: () => ({ wake }),
}));

const asleep = {
  state: "hibernated" as const,
  overBudget: false,
  disabled: false,
};

describe("waking a sleeping agent on open", () => {
  // TEST_SCENARIO: the first render with the agent loaded wakes it; later renders of the same open do not.
  it("wakes once per open", () => {
    const first = nextAutoWake(null, "a1", asleep);
    expect(first).toEqual({ decidedFor: "a1", wake: true });
    expect(nextAutoWake(first.decidedFor, "a1", asleep).wake).toBe(false);
  });

  // TEST_SCENARIO: leaving the chat clears the open, so the next open of the same agent wakes it again.
  it("wakes again after the chat is left and reopened", () => {
    const left = nextAutoWake("a1", null, undefined);
    expect(left.decidedFor).toBeNull();
    expect(nextAutoWake(left.decidedFor, "a1", asleep).wake).toBe(true);
  });

  // TEST_SCENARIO: switching to another agent is a new open of that agent.
  it("wakes the agent switched to", () => {
    expect(nextAutoWake("a1", "a2", asleep)).toEqual({
      decidedFor: "a2",
      wake: true,
    });
  });

  // TEST_SCENARIO: the decision waits until the agent is in the list.
  it("waits for the agent to load", () => {
    expect(nextAutoWake(null, "a1", undefined)).toEqual({
      decidedFor: null,
      wake: false,
    });
  });

  // TEST_SCENARIO: a wake from another view or a click is still running when the open decides; the open counts it as its own and asks for no second wake.
  it("counts a running wake as the open's wake", () => {
    expect(nextAutoWake(null, "a1", asleep, true)).toEqual({
      decidedFor: "a1",
      wake: false,
    });
  });

  // TEST_SCENARIO: an over-budget, disabled or awake agent is not woken, and the open still counts as decided.
  it("leaves over-budget, disabled and awake agents alone", () => {
    expect(nextAutoWake(null, "a1", { ...asleep, overBudget: true })).toEqual({
      decidedFor: "a1",
      wake: false,
    });
    expect(nextAutoWake(null, "a1", { ...asleep, disabled: true }).wake).toBe(
      false,
    );
    expect(nextAutoWake(null, "a1", { ...asleep, state: "running" }).wake).toBe(
      false,
    );
  });
});

function Opener() {
  useAutoWakeOnOpen("a1");
  return null;
}

function openView() {
  const root = createRoot(document.createElement("div"));
  const render = () => act(() => root.render(createElement(Opener)));
  render();
  return { render, close: () => act(() => root.unmount()) };
}

describe("an open while the agent is still falling asleep", () => {
  // TEST_SCENARIO: the view opens while the agent is hibernating; the open waits instead of deciding, and wakes the agent once it is asleep.
  it("wakes the agent once it is asleep", () => {
    const falling = { ...asleep, state: "hibernating" as const };
    const waiting = nextAutoWake(null, "a1", falling);
    expect(waiting).toEqual({ decidedFor: null, wake: false });
    expect(nextAutoWake(waiting.decidedFor, "a1", asleep).wake).toBe(true);
  });

  // TEST_SCENARIO: the user leaves a decided open for a hibernating agent and comes back; the earlier open has ended, so the agent come back to is woken again.
  it("ends the previous open", () => {
    const falling = { ...asleep, state: "hibernating" as const };
    const away = nextAutoWake("a1", "a2", falling);
    expect(nextAutoWake(away.decidedFor, "a1", asleep).wake).toBe(true);
  });
});

describe("a wake already running", () => {
  // TEST_SCENARIO: the chat and the sidebar list open the same sleeping agent together, or a wake from a click still runs; the open counts that wake as its own, so it asks for no second wake, and it does not wake the agent when that wake ends and fails.
  it("counts as the open's wake", () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    wake.mockClear();
    const { setRestartingAgent, clearRestartingAgent } = useStore.getState();
    setRestartingAgent("a1", {
      seenNonRunning: false,
      clickedAt: Date.now(),
      parkedAtClick: false,
    });
    const view = openView();
    expect(wake).not.toHaveBeenCalled();
    act(() => clearRestartingAgent("a1"));
    view.render();
    expect(wake).not.toHaveBeenCalled();
    view.close();

    const next = openView();
    expect(wake).toHaveBeenCalledExactlyOnceWith("a1");
    next.close();
  });
});

const sleepingRow = { id: "a1", ...asleep } as AgentView;

function Row({ open }: { open: boolean }) {
  useAutoWakeOnSidebarOpen(sleepingRow, open);
  return null;
}

function mountRow(open: boolean) {
  const root = createRoot(document.createElement("div"));
  const render = (isOpen: boolean) =>
    act(() => root.render(createElement(Row, { open: isOpen })));
  render(open);
  return { render, unmount: () => act(() => root.unmount()) };
}

describe("a sidebar row's open", () => {
  // TEST_SCENARIO: the user opens a sleeping agent's row; the sidebar then mounts again (a move between a chat and Home), and the mobile drawer mounts its own copy of the row, both with the row still open; the agent is woken once, since the open goes on. Closing the row and opening it again is a new open and wakes it again.
  it("wakes once per open of the row, across remounts", () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    wake.mockClear();
    const first = mountRow(true);
    expect(wake).toHaveBeenCalledExactlyOnceWith("a1");
    first.unmount();
    const again = mountRow(true);
    const drawer = mountRow(true);
    expect(wake).toHaveBeenCalledOnce();

    again.render(false);
    drawer.unmount();
    again.render(true);
    expect(wake).toHaveBeenCalledTimes(2);
    again.unmount();
  });
});

const idle = {
  state: "hibernated" as const,
  overBudget: false,
  disabled: false,
};

function walk(
  states: Pick<
    AgentView,
    "state" | "overBudget" | "disabled" | "startFailure"
  >[],
  waking = false,
  visible: boolean[] = [],
): boolean[] {
  let memo = NO_OPEN_WAKE;
  return states.map((agent, i) => {
    const next = nextOpenWake(memo, "a1", agent, waking, visible[i] ?? true);
    memo = next.memo;
    return next.wake;
  });
}

describe("a view open on the agent", () => {
  // TEST_SCENARIO: the agent falls asleep while its chat stays open, as when the tab's connection dropped; the view wakes it again once it finds it asleep.
  it("wakes the agent each time it falls asleep", () => {
    const up = { ...idle, state: "running" as const };
    expect(walk([idle, idle, up, idle, idle])).toEqual([
      true,
      false,
      false,
      true,
      false,
    ]);
  });

  // TEST_SCENARIO: the wake's call fails and the agent never leaves asleep; the view does not ask again, so a failing wake is no loop.
  it("asks once per sleep", () => {
    expect(walk([idle, idle, idle])).toEqual([true, false, false]);
  });

  // TEST_SCENARIO: the agent's last start never came up; the open retries it once, and a retry that fails again is not retried until the next open.
  it("retries a failed start once per open", () => {
    const starting = { ...idle, state: "starting" as const };
    const failed = {
      ...idle,
      startFailure: { reason: "NeverReady", message: "no answer" },
    };
    expect(walk([failed, starting, failed, starting, failed])).toEqual([
      true,
      false,
      false,
      false,
      false,
    ]);
  });

  // TEST_SCENARIO: a disabled or over-budget agent is never woken, and a wake already running counts as the view's own.
  it("leaves disabled, over-budget and already-waking agents alone", () => {
    expect(walk([{ ...idle, disabled: true }])).toEqual([false]);
    expect(walk([{ ...idle, overBudget: true }])).toEqual([false]);
    expect(walk([idle, idle], true)).toEqual([false, false]);
  });

  // TEST_SCENARIO: the agent is enabled while its chat stays open; the disabled stretch was no sleep the open dealt with, so the view wakes it once it is enabled.
  it("wakes an agent enabled while its view stays open", () => {
    const disabled = { ...idle, disabled: true };
    expect(walk([disabled, disabled, idle, idle])).toEqual([
      false,
      false,
      true,
      false,
    ]);
  });

  // TEST_SCENARIO: the page is hidden while the agent starts and falls asleep again; it follows the agent meanwhile and wakes it once shown.
  it("wakes on return after a sleep while hidden", () => {
    const up = { ...idle, state: "running" as const };
    expect(
      walk([idle, up, idle, idle], false, [true, false, false, true]),
    ).toEqual([true, false, false, true]);
  });

  // TEST_SCENARIO: switching to another agent is a new open, which wakes that agent.
  it("treats a switch as a new open", () => {
    const first = nextOpenWake(NO_OPEN_WAKE, "a1", idle);
    expect(nextOpenWake(first.memo, "a2", idle).wake).toBe(true);
  });
});

describe("a hidden page", () => {
  // TEST_SCENARIO: the chat is open in a background tab; nothing is woken until the tab is shown again.
  it("wakes the agent only once it is shown", () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    wake.mockClear();
    const visibility = vi
      .spyOn(document, "visibilityState", "get")
      .mockReturnValue("hidden");
    const view = openView();
    expect(wake).not.toHaveBeenCalled();
    visibility.mockReturnValue("visible");
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(wake).toHaveBeenCalledExactlyOnceWith("a1");
    view.close();
    visibility.mockRestore();
  });
});

describe("a sidebar row on a hidden page", () => {
  // TEST_SCENARIO: a chat link opened in a background tab opens its agent's sidebar row; the row wakes the agent only once the tab is shown.
  it("wakes the agent only once it is shown", () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    wake.mockClear();
    useStore.getState().setSidebarWakeDecided("a1", false);
    const visibility = vi
      .spyOn(document, "visibilityState", "get")
      .mockReturnValue("hidden");
    const row = mountRow(true);
    expect(wake).not.toHaveBeenCalled();
    visibility.mockReturnValue("visible");
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(wake).toHaveBeenCalledExactlyOnceWith("a1");
    row.render(false);
    row.unmount();
    visibility.mockRestore();
  });
});
