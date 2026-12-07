import { describe, expect, it } from "vitest";
import { createStore } from "zustand/vanilla";

import { createArtifactsSlice } from "../../modules/artifacts/store.js";
import { createBrowserSlice } from "../../modules/browser/store.js";
import { createFilesSlice } from "../../modules/files/store.js";
import {
  type DockedItems,
  dockedItemTab,
  hiddenSidePanelTabs,
  maximizableView,
} from "../../modules/sessions/lib/side-panel.js";
import { createAgentPanelsSlice } from "../../modules/sessions/store/agent-panels.js";
import { createSidePanelSlice } from "../../modules/sessions/store/side-panel.js";
import type { PlatformStore } from "../../store.js";

/**
 * TEST_OVERVIEW: Side-panel tab visibility, docked-item ownership, maximize
 * view keys, and store state transitions for docked items and drafts.
 */

const NOTHING_DOCKED: DockedItems = {
  file: false,
  artifact: false,
  processOutput: false,
  changes: false,
  processes: false,
  browser: false,
  delegation: false,
};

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

describe("docked item tab ownership", () => {
  it("TEST_SCENARIO: a docked file belongs to the Files tab", () => {
    expect(dockedItemTab({ ...NOTHING_DOCKED, file: true })).toBe("files");
    expect(dockedItemTab(NOTHING_DOCKED)).toBe(null);
  });
});

describe("tab availability", () => {
  it("TEST_SCENARIO: an agent without a browser display, processes, or a git repository hides those tabs", () => {
    const unavailable = hiddenSidePanelTabs({
      agent: true,
      artifacts: true,
      canOpenBrowser: false,
      changes: false,
      processesEnabled: false,
    });
    expect(unavailable.has("browser")).toBe(true);
    expect(unavailable.has("processes")).toBe(true);
    expect(unavailable.has("changes")).toBe(true);
    expect(unavailable.has("files")).toBe(false);
    expect(unavailable.has("approvals")).toBe(false);
  });

  it("TEST_SCENARIO: a page outside an Agent's chat offers only Approvals", () => {
    const hidden = hiddenSidePanelTabs({
      agent: false,
      artifacts: false,
      canOpenBrowser: true,
      changes: false,
      processesEnabled: true,
    });
    expect(hidden.has("files")).toBe(true);
    expect(hidden.has("processes")).toBe(true);
    expect(hidden.has("artifacts")).toBe(true);
    expect(hidden.has("approvals")).toBe(false);
  });
});

describe("opening a docked item", () => {
  it("TEST_SCENARIO: a file, the browser or the changes opened from anywhere switch the panel to their own tab", () => {
    const store = panelStore();
    store.getState().setSidePanelTab(null);

    store.getState().setDock({ kind: "file", path: "/home/agent/a.md" });
    expect(store.getState().sidePanelTab).toBe("files");

    store.getState().setOpenBrowser("agent-a");
    expect(store.getState().sidePanelTab).toBe("browser");

    store.getState().setDock({ kind: "changes", agentId: "agent-a" });
    expect(store.getState().sidePanelTab).toBe("changes");
  });
});

describe("a docked item's draft", () => {
  it("TEST_SCENARIO: the panel holds one docked item, so the draft the previous one kept is dropped when another opens", () => {
    const store = panelStore();
    store.getState().setDock({ kind: "file", path: "/a.md" }, { edit: true });
    expect(store.getState().openFileDirty).toBe(false);
    expect(store.getState().openFileEdit).toBe(true);

    store.getState().setDock({ kind: "file", path: "/a.md" });
    store.getState().setOpenFileDirty(true);
    store.getState().setDock({ kind: "artifact", id: "art-1" });
    expect(store.getState().openFileDirty).toBe(false);
    expect(store.getState().openFileEdit).toBe(false);

    store.getState().setOpenArtifactEdit(true);
    store.getState().setOpenArtifactDirty(true);
    store.getState().setDock({ kind: "process-output", key: "proc-1" });
    expect(store.getState().openArtifactDirty).toBe(false);
    expect(store.getState().openArtifactEdit).toBe(false);
  });

  it("TEST_SCENARIO: reopening the artifact the panel already holds keeps its unsaved draft", () => {
    const store = panelStore();
    store.getState().setDock({ kind: "artifact", id: "art-1" });
    store.getState().setOpenArtifactDirty(true);
    store.getState().setDock({ kind: "artifact", id: "art-1" }, { edit: true });
    expect(store.getState().openArtifactDirty).toBe(true);
    expect(store.getState().openArtifactEdit).toBe(true);
  });
});

describe("the panel on load", () => {
  it("TEST_SCENARIO: a conversation opens with the side panel closed and nothing maximized", () => {
    const state = panelStore().getState();
    expect(state.sidePanelTab).toBe(null);
    expect(state.sidePanelMaximized).toBe(null);
  });
});

describe("a maximized panel", () => {
  it("TEST_SCENARIO: collapsing the panel brings the chat back, so the next view opens docked rather than maximized", () => {
    const store = panelStore();
    store.getState().setOpenBrowser("agent-1");
    store.getState().setSidePanelMaximized("browser");
    store.getState().setSidePanelTab(null);
    expect(store.getState().sidePanelMaximized).toBe(null);
  });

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
    expect(maximizableView("browser", true, null, null)).toBe("browser");
    expect(maximizableView("files", true, "/a.md", null)).toBe("file:/a.md");
    expect(maximizableView("files", false, "/a.md", null)).toBe(null);
    expect(maximizableView("artifacts", true, null, "a1")).toBe("artifact:a1");
    expect(maximizableView("artifacts", false, null, "a1")).toBe(null);
    expect(maximizableView("artifacts", true, null, null)).toBe(null);
  });
});
