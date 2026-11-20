// @vitest-environment happy-dom
// TEST_OVERVIEW: In an Agent's chat the Files and Artifacts sections start closed, so the conversation has the width; a choice stored for that Agent still wins, and the old global choice is dropped. On a desktop the column beside the conversation, 320 px as the design's chat refresh draws it, holds only the open ones and is gone while none is, two open ones stack with a divider, and a section's X closes it; Processes is never in it, since it docks beside the conversation instead. The thin strip across the top shows its border while anything is open beside the conversation. A phone keeps every section, Processes too, in a screen of its own, each folding from its header. The chat header flanks the messages' column where the chat is wide enough, and sits at its edges where it is not.
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStore } from "zustand/vanilla";

import type { AgentPanels } from "../../modules/sessions/lib/agent-panels.js";
import type { PlatformStore } from "../../store.js";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

const viewport = vi.hoisted(() => ({ desktop: true }));

function sectionStub(id: string) {
  return (props: {
    open: boolean;
    onToggle?: () => void;
    onClose?: () => void;
  }) =>
    createElement(
      "section",
      {
        "data-testid": `section-${id}`,
        "data-open": String(props.open),
        "data-folds": String(props.onToggle !== undefined),
      },
      props.onClose &&
        createElement(
          "button",
          {
            type: "button",
            "aria-label": `Close ${id}`,
            onClick: props.onClose,
          },
          "x",
        ),
    );
}

vi.mock("../../modules/files/components/files-panel.js", () => ({
  FilesPanel: sectionStub("files"),
}));
vi.mock("../../modules/artifacts/components/chat-artifacts-panel.js", () => ({
  ChatArtifactsPanel: sectionStub("artifacts"),
}));
vi.mock("../../modules/processes/components/processes-panel.js", () => ({
  ProcessesPanel: sectionStub("processes"),
}));
vi.mock("../../modules/home/components/approvals-panel.js", () => ({
  ApprovalsDrawer: () => null,
}));
vi.mock(
  "../../modules/platform/components/sidebar/mobile-menu-button.js",
  () => ({ MobileMenuButton: () => null }),
);
vi.mock("../../hooks/use-is-desktop.js", () => ({
  WIDE_DESKTOP_QUERY: "(min-width: 64rem)",
  useIsDesktop: () => viewport.desktop,
}));

const { TooltipProvider } = await import("../../components/ui/tooltip.js");
const { createAgentPanelsSlice } =
  await import("../../modules/sessions/store/agent-panels.js");
const { sectionOpen } =
  await import("../../modules/sessions/lib/agent-panels.js");
const { ClassicChatLayout } =
  await import("../../modules/sessions/components/classic-chat-layout.js");
const { useStore } = await import("../../store.js");

let host: HTMLDivElement;
let root: Root;

function render(node: ReactNode) {
  act(() => root.render(createElement(TooltipProvider, null, node)));
}

function layout(processesEnabled = false, panel: "dock" | null = null) {
  return createElement(ClassicChatLayout, {
    identity: createElement("span", { "data-testid": "identity" }),
    status: null,
    activity: createElement("span", { "data-testid": "activity" }),
    notices: createElement("p", { "data-testid": "notices" }),
    agentId: "agent-a",
    agentName: "Alpha",
    processesEnabled,
    onOpenFile: () => {},
    panel,
    dockHiddenOnPhone: false,
    dock: panel && createElement("div", { "data-testid": "dock" }),
    maximizable: null,
    onClosePanel: () => {},
    children: createElement("div", { "data-testid": "conversation" }),
  });
}

function panels(entry: AgentPanels) {
  useStore.setState({ agentPanels: { "agent-a": entry } });
}

const byTestId = (id: string) =>
  host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const column = () => byTestId("chat-sections")!;
const strip = () => byTestId("chat-top-strip")!;
const shownSections = () =>
  [...column().querySelectorAll("section")].map((s) =>
    s.getAttribute("data-testid"),
  );

function click(el: Element | null) {
  act(() => (el as HTMLElement).click());
}

beforeEach(() => {
  localStorage.clear();
  viewport.desktop = true;
  useStore.setState({ mobileScreen: "chat" });
  panels({ processesSection: false });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("the default for a person with no stored choice", () => {
  function sectionsOnStart() {
    const store = createStore<PlatformStore>()(
      (...a) => ({ ...createAgentPanelsSlice(...a) }) as PlatformStore,
    );
    const { agentPanels } = store.getState();
    return {
      files: sectionOpen(agentPanels, "agent-a", "files"),
      artifacts: sectionOpen(agentPanels, "agent-a", "artifacts"),
    };
  }

  // TEST_SCENARIO: nothing is stored, so both sections start closed and the conversation has the width.
  it("starts Files and Artifacts closed", () => {
    expect(sectionsOnStart()).toEqual({ files: false, artifacts: false });
  });

  // TEST_SCENARIO: the person opened both for this Agent before, and the stored choice brings them back open.
  it("keeps a section the person left open for the Agent", () => {
    localStorage.setItem(
      "platform-agent-panels",
      JSON.stringify({ "agent-a": { files: true, artifacts: true } }),
    );
    expect(sectionsOnStart()).toEqual({ files: true, artifacts: true });
  });

  // TEST_SCENARIO: an open choice stored for every Agent at once, before choices were kept per Agent, is removed and leaves both sections closed.
  it("drops the old global choice", () => {
    localStorage.setItem("platform-artifacts-open", "1");
    localStorage.setItem("platform-files-open", "1");
    expect(sectionsOnStart()).toEqual({ files: false, artifacts: false });
    expect(localStorage.getItem("platform-files-open")).toBeNull();
    expect(localStorage.getItem("platform-artifacts-open")).toBeNull();
  });
});

describe("the column beside the conversation on a desktop", () => {
  // TEST_SCENARIO: no section is open, so the column draws none and is hidden, and the notices move above the conversation.
  it("is gone while no section is open", () => {
    render(layout());
    expect(shownSections()).toEqual([]);
    expect(column().className).toContain("md:!hidden");
    expect(column().contains(byTestId("notices"))).toBe(false);
    expect(byTestId("notices")).not.toBeNull();
  });

  // TEST_SCENARIO: only Artifacts is open, so the column draws it alone, 320 px wide, with its X and no fold.
  it("draws only the open section", () => {
    panels({ artifacts: true });
    render(layout());
    expect(shownSections()).toEqual(["section-artifacts"]);
    expect(column().className).not.toContain("md:!hidden");
    expect(column().className).toContain("md:w-[320px]");
    expect(byTestId("section-artifacts")!.dataset.folds).toBe("false");
  });

  // TEST_SCENARIO: Files and Artifacts are both open, so they stack in the column, Files above, with a divider between them that resizes the pair.
  it("stacks two open sections with a divider", () => {
    panels({ files: true, artifacts: true });
    render(layout());
    expect(shownSections()).toEqual(["section-files", "section-artifacts"]);
    const files = byTestId("section-files")!;
    const divider = files.nextElementSibling;
    expect(divider?.getAttribute("role")).toBe("separator");
    expect(divider?.nextElementSibling).toBe(byTestId("section-artifacts"));
  });

  // TEST_SCENARIO: a section's X closes it, and once the last open section closes the column goes too.
  it("closes a section from its X", () => {
    panels({ files: true });
    render(layout());
    click(host.querySelector('[aria-label="Close files"]'));
    expect(useStore.getState().agentPanels["agent-a"]?.files).toBe(false);
    expect(shownSections()).toEqual([]);
    expect(column().className).toContain("md:!hidden");
  });

  // TEST_SCENARIO: the Agent's processes are on and Files and Artifacts are closed; Processes docks beside the conversation instead, so the column stays gone.
  it("never holds Processes", () => {
    render(layout(true));
    expect(shownSections()).toEqual([]);
    expect(column().className).toContain("md:!hidden");
  });
});

describe("the chat's header and the strip above it", () => {
  // TEST_SCENARIO: the agent menu sits in the conversation's own header, and the notifications live in the strip across the top.
  it("put the agent menu beside the conversation and the bell on top", () => {
    render(layout());
    const header = host.querySelector("header")!;
    expect(header.contains(byTestId("identity"))).toBe(true);
    expect(header.parentElement!.contains(byTestId("conversation"))).toBe(true);
    expect(strip().contains(byTestId("activity"))).toBe(true);
    expect(host.querySelectorAll('[data-testid="activity"]')).toHaveLength(1);
  });

  // TEST_SCENARIO: a phone has no strip, so the bell sits at the end of the chat's header instead, still drawn once.
  it("puts the bell in the header on a phone", () => {
    viewport.desktop = false;
    render(layout());
    expect(host.querySelector("header")!.contains(byTestId("activity"))).toBe(
      true,
    );
    expect(host.querySelectorAll('[data-testid="activity"]')).toHaveLength(1);
  });

  // TEST_SCENARIO: nothing is open beside the conversation, so the strip's border is transparent; a section or a docked panel draws it.
  it("draws the strip's border only while something is open", () => {
    render(layout());
    expect(strip().className).toContain("border-transparent");
    act(() => panels({ files: true }));
    expect(strip().className).toContain("border-border");
    act(() => panels({ files: false }));
    render(layout(false, "dock"));
    expect(strip().className).toContain("border-border");
  });
});

describe("the sections screen on a phone", () => {
  // TEST_SCENARIO: a phone opens the column as a screen of its own, so it draws every section, Processes too, closed ones included, and each folds from its header instead of closing with an X.
  it("draws every section, each folding from its header", () => {
    viewport.desktop = false;
    render(layout(true));
    expect(shownSections()).toEqual([
      "section-files",
      "section-artifacts",
      "section-processes",
    ]);
    expect(byTestId("section-files")!.dataset.folds).toBe("true");
    expect(host.querySelector('[aria-label="Close files"]')).toBeNull();
  });
});

describe("the chat header", () => {
  /* TEST_SCENARIO: happy-dom lays nothing out, so each test gives the header and its two ends their widths */
  function widths(header: number, start: number, end: number) {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        /* TEST_SCENARIO: a running count inside an end widens it by its own width, as a laid-out one would */
        const running = this.querySelector('[data-testid="running"]') ? 110 : 0;
        const width =
          this.tagName === "HEADER"
            ? header
            : this.dataset.testid === "chat-header-start"
              ? start + running
              : this.dataset.testid === "chat-header-end"
                ? end + running
                : 0;
        return {
          width,
          height: 0,
          top: 0,
          left: 0,
          right: width,
          bottom: 0,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        } as DOMRect;
      },
    );
  }
  afterEach(() => vi.restoreAllMocks());

  function renderHeader(running = false) {
    render(
      createElement(ClassicChatLayout, {
        ...(layout().props as object),
        status: running
          ? createElement("button", { "data-testid": "running" }, "1 running")
          : null,
        newChat: createElement("button", { "data-testid": "new-chat" }),
      } as never),
    );
    const start = byTestId("chat-header-start")!;
    const end = byTestId("chat-header-end")!;
    return { start, end, row: start.parentElement! };
  }

  // TEST_SCENARIO: where the chat is wide enough, the header flanks the content well, as the design review drew it: three columns around the messages' 749 px, the agent menu ending in the first and New chat starting in the third; a narrower chat keeps both inside the messages' column, at their edges.
  it("flanks the messages' column, or sits at its edges", () => {
    widths(1400, 200, 100);
    const { start, end, row } = renderHeader();
    expect(start.contains(byTestId("identity"))).toBe(true);
    expect(end.contains(byTestId("new-chat"))).toBe(true);
    expect(row.className).toContain("max-w-[813px]");
    expect(row.className).toContain("md:@xl/chat:px-8");
    expect(row.className).toContain(
      "@5xl/chat:grid-cols-[1fr_minmax(0,749px)_1fr]",
    );
    expect(start.className).toContain("@5xl/chat:justify-self-end");
    expect(end.className).toContain("@5xl/chat:col-start-3");
    expect(end.className).toContain("@5xl/chat:justify-self-start");
  });

  // TEST_SCENARIO: a wide chat whose margin is narrower than the agent menu — a long name, the Shared badge, the running count, the sidebar expanded — keeps the header inside the messages' column, as a narrow chat does, so no part of the menu goes under the sidebar.
  it("moves into the messages' column when the agent menu does not fit beside it", () => {
    widths(1050, 230, 100);
    const { start, end, row } = renderHeader();
    expect(row.className).toContain("md:@xl/chat:px-8");
    expect(row.className).not.toContain("@5xl/chat:grid");
    expect(start.className).not.toContain("@5xl/chat:justify-self-end");
    expect(end.className).not.toContain("@5xl/chat:col-start-3");
  });

  // TEST_SCENARIO: the running count comes and goes as the Agent's processes start and end, and its badges as turns end; neither moves the header: flanking, the status opens the messages' column beside the agent menu, so the menu fits its margin, and keeps its place, while the Agent runs as while it idles.
  it("keeps its layout while the Agent runs and while it idles", () => {
    widths(1050, 120, 100);
    const running = renderHeader(true);
    expect(running.start.contains(byTestId("running"))).toBe(false);
    expect(running.end.contains(byTestId("running"))).toBe(false);
    expect(running.row.className).toContain("@5xl/chat:grid");
    expect(running.start.className).toContain("@5xl/chat:justify-self-end");
    expect(running.end.className).toContain("@5xl/chat:col-start-3");
    const status = byTestId("chat-header-status")!;
    expect(status.contains(byTestId("running"))).toBe(true);
    expect(status.className).toContain("@5xl/chat:col-start-2");
    expect(status.className).toContain("@5xl/chat:justify-self-start");
  });
});
