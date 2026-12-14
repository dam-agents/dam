import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { create, type StateCreator } from "zustand";

import {
  createNavigationSlice,
  type NavigationSlice,
} from "../../modules/platform/store/navigation.js";
import {
  type AgentSettingsSlice,
  createAgentSettingsSlice,
} from "../../modules/sandboxes/store.js";

// TEST_OVERVIEW: A link in an Agent's settings that leads to another page — Connect a provider or Manage providers, to Settings → Providers — closes the Agent's settings, so the page it opens is not hidden behind them. Leaving the chat waits for the person: until it lets the person go (it may first ask whether to discard an unsaved file), the Agent's settings stay open.

type Store = NavigationSlice &
  AgentSettingsSlice & {
    view: string;
    leaveChatContext: (navigate: () => void) => void;
  };

function storeAt(path: string, leaveChatContext = (go: () => void) => go()) {
  vi.stubGlobal("history", { state: null, pushState: () => {} });
  vi.stubGlobal("window", {
    location: { pathname: path, origin: "http://ui", search: "", hash: "" },
  });
  vi.stubGlobal("sessionStorage", { getItem: () => null });
  return create<Store>()((...a) => ({
    ...createAgentSettingsSlice(...a),
    ...(createNavigationSlice as unknown as StateCreator<NavigationSlice>)(
      ...a,
    ),
    leaveChatContext,
  }));
}

describe("a page opened from an Agent's settings", () => {
  beforeEach(() => vi.unstubAllGlobals());
  afterEach(() => vi.unstubAllGlobals());

  it("TEST_SCENARIO: Manage providers closes the Agent's settings and shows Settings → Providers", () => {
    const store = storeAt("/");
    store.getState().openAgentSettings("agent-1", "providers");

    store.getState().navigateToSettings("providers");

    expect(store.getState().agentSettings).toBeNull();
    expect(store.getState().view).toBe("settings");
    expect(store.getState().settingsTab).toBe("providers");
  });

  it("TEST_SCENARIO: from the chat, the Agent's settings close only once the chat lets the person leave", () => {
    let leave: (() => void) | null = null;
    const store = storeAt("/chat/agent-1", (go) => {
      leave = go;
    });
    store.getState().openAgentSettings("agent-1", "providers");

    store.getState().navigateToSettings("providers");

    expect(store.getState().agentSettings).not.toBeNull();
    expect(store.getState().view).toBe("chat");
    leave!();
    expect(store.getState().agentSettings).toBeNull();
    expect(store.getState().view).toBe("settings");
  });

  it("TEST_SCENARIO: another page, such as a starter kit, closes them too", () => {
    const store = storeAt("/");
    store.getState().openAgentSettings("agent-1", "setup");

    store.getState().navigateToStarterKit("catalog-1", "kit-1");

    expect(store.getState().agentSettings).toBeNull();
    expect(store.getState().view).toBe("starter-kit");
  });
});
