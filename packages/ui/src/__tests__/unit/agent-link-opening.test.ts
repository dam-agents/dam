// @vitest-environment happy-dom
// TEST_OVERVIEW: Confirming a Restricted Agent's link changes when it opens, not where it points. Relative addresses keep the browser's normal document-relative resolution.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, test, vi } from "vitest";

const state = vi.hoisted(() => ({ showConfirm: vi.fn() }));
vi.mock("../../store.js", () => ({
  useStore: (select: (value: typeof state) => unknown) => select(state),
}));
vi.mock("../../modules/agents/contexts/outside-content-context.js", () => ({
  useContentScope: () => ({ outside: "held", insideHosts: [] }),
}));

import { OwnAppLinkContext } from "../../modules/agents/contexts/own-app-link-context.js";
import { useOpenAgentLink } from "../../modules/agents/hooks/use-open-agent-link.js";

afterEach(() => vi.unstubAllGlobals());

// TEST_SCENARIO: A relative link in a chat form resolves beside the current session, and a fragment stays on that session. Neither is silently rebased to the app root.
test.each([
  ["another-session", "https://dam.example.test/chat/agent/another-session"],
  ["#details", "https://dam.example.test/chat/agent/current#details"],
])("preserves the destination of %s", (address, expected) => {
  const open = vi.fn();
  vi.stubGlobal("window", {
    location: {
      origin: "https://dam.example.test",
      href: "https://dam.example.test/chat/agent/current",
    },
    open,
  });
  let follow: (value: string) => void = () => {
    throw new Error("Not rendered");
  };
  function LinkHarness() {
    follow = useOpenAgentLink();
    return null;
  }
  renderToStaticMarkup(createElement(LinkHarness));
  follow(address);
  expect(open).toHaveBeenCalledWith(expected, "_blank", "noopener,noreferrer");
  expect(state.showConfirm).not.toHaveBeenCalled();
});

// TEST_SCENARIO: a link to one of a Restricted Agent's own Apps leaves nothing: the place that shows the reply opens the Agent's browser panel on it, so no tab opens and no question is asked. Any other link goes on as before.
test("hands a link to the agent's own App to the panel", () => {
  const open = vi.fn();
  vi.stubGlobal("window", {
    location: {
      origin: "https://dam.example.test",
      href: "https://dam.example.test/chat/agent/current",
    },
    open,
  });
  const taken: string[] = [];
  let follow: (value: string) => void = () => {
    throw new Error("Not rendered");
  };
  function LinkHarness() {
    follow = useOpenAgentLink();
    return null;
  }
  renderToStaticMarkup(
    createElement(
      OwnAppLinkContext.Provider,
      {
        value: (address) =>
          address.startsWith("https://app-pr-1.env.example.test/") &&
          taken.push(address) > 0,
      },
      createElement(LinkHarness),
    ),
  );
  follow("https://app-pr-1.env.example.test/board");
  expect(taken).toEqual(["https://app-pr-1.env.example.test/board"]);
  expect(open).not.toHaveBeenCalled();
  expect(state.showConfirm).not.toHaveBeenCalled();
});
