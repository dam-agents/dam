// @vitest-environment happy-dom
// TEST_OVERVIEW: Every Keycloak login page applies the light or dark class directly on mount in useLoginPageSetup without injecting an inline script tag. The theme preference resolves from the kc_theme query parameter (persisted to localStorage), then stored localStorage, then the system media query, and survives remounts alongside keycloakify's useSetClassName.
import { createGetKcContextMock } from "keycloakify/login/KcContext";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useLoginPageSetup } from "../login/hooks/use-login-page-setup.js";
import type { I18n } from "../login/i18n.js";
import type { KcContext, KcContextExtension } from "../login/KcContext.js";

const useInitializeSpy = vi.fn((params: unknown) => {
  void params;
  return { isReadyToRender: true };
});

vi.mock("keycloakify/login/Template.useInitialize", () => ({
  useInitialize: (params: unknown) => useInitializeSpy(params),
}));

const { getKcContextMock } = createGetKcContextMock({
  kcContextExtension: {
    themeName: "platform",
    properties: {
      PLATFORM_ALLOW_PASSWORD: "true",
      PLATFORM_SHARE_CLIENT_ID: "platform-share",
      PLATFORM_BRAND_NAME_MEANINGS: "[]",
      PLATFORM_DOCS_URL: "",
      PLATFORM_LOGIN_COMMUNITY_LABEL: "",
      PLATFORM_LOGIN_COMMUNITY_URL: "",
      PLATFORM_API_URL: "",
    },
  } satisfies KcContextExtension,
  kcContextExtensionPerPage: {},
});

const i18n = {
  msg: (key: string) => key,
  msgStr: (key: string) => key,
  advancedMsg: (key: string) => key,
  advancedMsgStr: (key: string) => key,
} as unknown as I18n;

function Harness({ kcContext }: { kcContext: KcContext }) {
  useLoginPageSetup({ kcContext, i18n, doUseDefaultCss: false });
  return null;
}

let container: HTMLDivElement;
let root: Root;

function setSystemDark(matches: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: query === "(prefers-color-scheme: dark)" ? matches : false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
}

function mount(search = "") {
  window.history.replaceState({}, "", `/login${search}`);
  const kcContext = getKcContextMock({ pageId: "login.ftl" });
  act(() => root.render(<Harness kcContext={kcContext} />));
  return kcContext;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  useInitializeSpy.mockClear();
  document.documentElement.className = "";
  document.querySelectorAll("script").forEach((s) => s.remove());
  localStorage.clear();
  setSystemDark(false);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("useLoginPageSetup theme application", () => {
  // TEST_SCENARIO: a valid kc_theme query parameter ("dark", "light", or "system") applies the matching dark class on documentElement and persists the choice to localStorage.
  it("applies valid kc_theme URL params and persists to localStorage", () => {
    setSystemDark(true);

    mount("?kc_theme=dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(localStorage.getItem("platform-theme")).toBe("dark");

    act(() => root.unmount());
    root = createRoot(container);
    mount("?kc_theme=light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(localStorage.getItem("platform-theme")).toBe("light");

    act(() => root.unmount());
    root = createRoot(container);
    mount("?kc_theme=system");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(localStorage.getItem("platform-theme")).toBe("system");
  });

  // TEST_SCENARIO: an unrecognized kc_theme query parameter is ignored rather than persisted, falling back to the valid preference stored in localStorage.
  it("falls back to stored preference when kc_theme URL param is invalid", () => {
    localStorage.setItem("platform-theme", "dark");
    mount("?kc_theme=sepia");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(localStorage.getItem("platform-theme")).toBe("dark");
  });

  // TEST_SCENARIO: when storage access throws, a valid kc_theme URL param still wins over the system preference even if setItem fails, and without a URL param a failing getItem falls back cleanly to system preference without throwing or warning.
  it("falls back cleanly when localStorage throws on setItem or getItem", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const getItem = vi.fn(() => {
      throw new DOMException("denied", "SecurityError");
    });
    const setItem = vi.fn(() => {
      throw new DOMException("denied", "SecurityError");
    });
    vi.stubGlobal("localStorage", { getItem, setItem });

    setSystemDark(false);
    mount("?kc_theme=dark");
    expect(setItem).toHaveBeenCalledWith("platform-theme", "dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(warn).not.toHaveBeenCalled();

    act(() => root.unmount());
    root = createRoot(container);
    document.documentElement.className = "";
    setSystemDark(true);
    mount("");
    expect(getItem).toHaveBeenCalledWith("platform-theme");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(warn).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: with no URL override or stored preference, system theme follows prefers-color-scheme for both dark and light modes.
  it("follows matchMedia prefers-color-scheme for system dark and light", () => {
    setSystemDark(true);
    mount();
    expect(document.documentElement.classList.contains("dark")).toBe(true);

    act(() => root.unmount());
    root = createRoot(container);
    setSystemDark(false);
    mount();
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });

  // TEST_SCENARIO: unmounting and remounting with real keycloakify useSetClassName preserves the dark class on html and keeps useInitialize wired.
  it("preserves the dark class across remounts alongside useSetClassName", () => {
    const kcContext = mount("?kc_theme=dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(useInitializeSpy).toHaveBeenCalledWith({
      kcContext,
      doUseDefaultCss: false,
    });

    act(() => root.unmount());
    expect(document.documentElement.classList.contains("dark")).toBe(true);

    root = createRoot(container);
    mount();
    expect(document.documentElement.classList.contains("dark")).toBe(true);
  });

  // TEST_SCENARIO: theme application runs directly in React without injecting any inline script tags into the document, staying compatible with strict inline-script-blocking CSP.
  it("injects zero inline script tags", () => {
    mount("?kc_theme=dark");
    expect(document.querySelectorAll("script")).toHaveLength(0);
  });
});
