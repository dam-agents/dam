import { describe, expect, it } from "vitest";
import { createStore } from "zustand/vanilla";

import { createArtifactsSlice } from "../../modules/artifacts/store.js";
import { createBrowserSlice } from "../../modules/browser/store.js";
import { createFilesSlice } from "../../modules/files/store.js";
import { maximizableView } from "../../modules/sessions/lib/dock.js";
import { createAgentPanelsSlice } from "../../modules/sessions/store/agent-panels.js";
import { createSidePanelSlice } from "../../modules/sessions/store/side-panel.js";
import type { PlatformStore } from "../../store.js";

/**
 * TEST_OVERVIEW: Maximize view keys and store state transitions for approvals,
 * docked items, and drafts.
 */

function panelStore() {
  return createStore<PlatformStore>()(
    (...a) =>
      ({
        ...createFilesSlice(...a),
        ...createArtifactsSlice(...a),
        ...createBrowserSlice(...a),
        ...createSidePanelSlice(...a),
        ...createAgentPanelsSlice(...a),
      }) as PlatformStore,
  );
}

describe("a docked item's draft", () => {
  it("TEST_SCENARIO: the panel holds one docked item, so the draft the previous one kept is dropped when another opens", () => {
    const store = panelStore();
    store.getState().setDock({ kind: "file", path: "/a.md" }, { edit: true });
    expect(store.getState().dockDirty).toBe(false);
    expect(store.getState().dockEdit).toBe(true);

    store.getState().setDock({ kind: "file", path: "/a.md" });
    store.getState().setDockDirty(true);
    store.getState().setDock({ kind: "artifact", id: "art-1" });
    expect(store.getState().dockDirty).toBe(false);
    expect(store.getState().dockEdit).toBe(false);

    store.getState().setDockEdit(true);
    store.getState().setDockDirty(true);
    store.getState().setDock({ kind: "process-output", key: "proc-1" });
    expect(store.getState().dockDirty).toBe(false);
    expect(store.getState().dockEdit).toBe(false);
  });

  it("TEST_SCENARIO: reopening the artifact the panel already holds keeps its unsaved draft", () => {
    const store = panelStore();
    store.getState().setDock({ kind: "artifact", id: "art-1" });
    store.getState().setDockDirty(true);
    store.getState().setDock({ kind: "artifact", id: "art-1" }, { edit: true });
    expect(store.getState().dockDirty).toBe(true);
    expect(store.getState().dockEdit).toBe(true);
  });
});

describe("the panel on load", () => {
  it("TEST_SCENARIO: a conversation opens with approvals closed, artifact panel closed, and nothing maximized", () => {
    const state = panelStore().getState();
    expect(state.approvalsOpen).toBe(false);
    expect(state.artifactPanelOpen).toBe(false);
    expect(state.sidePanelMaximized).toBe(null);
  });
});

describe("approvals and artifact panel coordination", () => {
  it("TEST_SCENARIO: opening Approvals hides the artifact panel, closing Approvals clears maximize, and opening a dock closes Approvals", () => {
    const store = panelStore();
    store.getState().setDock({ kind: "artifact", id: "a1" });
    expect(store.getState().artifactPanelOpen).toBe(true);
    store.getState().setSidePanelMaximized("artifact:a1");

    store.getState().setApprovalsOpen(true);
    expect(store.getState().approvalsOpen).toBe(true);
    expect(store.getState().artifactPanelOpen).toBe(false);

    store.getState().setApprovalsOpen(false);
    expect(store.getState().approvalsOpen).toBe(false);
    expect(store.getState().sidePanelMaximized).toBe(null);

    store.getState().setApprovalsOpen(true);
    store.getState().setDock({ kind: "file", path: "/a.md" });
    expect(store.getState().approvalsOpen).toBe(false);
    expect(store.getState().artifactPanelOpen).toBe(false);
  });
});

describe("a maximized panel", () => {
  it("TEST_SCENARIO: a link that opens the browser the panel already shows keeps it maximized, so following the agent does not shrink the view", () => {
    const store = panelStore();
    store.getState().setOpenBrowser("agent-1");
    store.getState().setSidePanelMaximized("browser");
    store.getState().setOpenBrowser("agent-1", "http://localhost:4444/");
    expect(store.getState().sidePanelMaximized).toBe("browser");
  });

  it("TEST_SCENARIO: opening a different item ends the maximized view of the one it evicts", () => {
    const store = panelStore();
    store.getState().setOpenBrowser("agent-1");
    store.getState().setSidePanelMaximized("browser");
    store.getState().setDock({ kind: "file", path: "/a.md" });
    expect(store.getState().sidePanelMaximized).toBe(null);
  });

  it("TEST_SCENARIO: closing the browser ends its maximized state", () => {
    const store = panelStore();
    store.getState().setOpenBrowser("agent-1");
    store.getState().setSidePanelMaximized("browser");
    store.getState().setOpenBrowser(null);
    expect(store.getState().sidePanelMaximized).toBe(null);
  });
});

describe("the maximizable views", () => {
  it("TEST_SCENARIO: only the browser, an open file and an open artifact maximize, and each file or artifact is its own view", () => {
    expect(maximizableView({ kind: "browser", agentId: "a1" })).toBe("browser");
    expect(maximizableView({ kind: "file", path: "/a.md" })).toBe("file:/a.md");
    expect(maximizableView({ kind: "artifact", id: "a1" })).toBe("artifact:a1");
    expect(maximizableView({ kind: "changes", agentId: "a1" })).toBe(null);
    expect(maximizableView(null)).toBe(null);
  });
});
