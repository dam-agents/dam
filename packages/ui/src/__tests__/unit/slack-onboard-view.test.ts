// @vitest-environment happy-dom
// TEST_OVERVIEW: The page a DM's "Get started" opens binds the person's assistant by itself only when the server proved the signed-in account is the Slack person the link was issued for, and then sends that bind once, even when React runs its effects twice; any other account gets the Connect click and nothing is sent unasked.
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ sent: [] as unknown[] }));
vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: { agentId: "assistant-1", ready: true } }),
}));
vi.mock("../../trpc.js", () => ({
  trpc: { assistants: { state: { queryOptions: () => ({}) } } },
}));
vi.mock("../../modules/agents/api/queries.js", () => ({
  useAgents: () => ({ data: { list: [{ id: "assistant-1", name: "Dammy" }] } }),
}));
vi.mock("../../modules/slack/api/mutations.js", () => ({
  useBindSlackChannel: () => ({
    status: "idle",
    error: null,
    mutate: (input: unknown) => void state.sent.push(input),
  }),
}));

const { SlackOnboardView } =
  await import("../../modules/slack/views/slack-onboard-view.js");

let root: Root | null = null;
const render = (sameAccount: boolean) => {
  const container = document.createElement("div");
  root = createRoot(container);
  act(() =>
    root!.render(
      createElement(
        StrictMode,
        null,
        createElement(SlackOnboardView, {
          flowId: "flow-1",
          sameAccount,
          picker: null,
        }),
      ),
    ),
  );
  return container;
};
afterEach(() => {
  act(() => root?.unmount());
  state.sent = [];
});

/** TEST_SCENARIO: AC-2 — a proven account's page binds the assistant without a click, and sends that bind once under StrictMode's doubled effects. */
it("binds a proven account once, without a click", () => {
  render(true);
  expect(state.sent).toEqual([{ agentId: "assistant-1", flowId: "flow-1" }]);
});

/** TEST_SCENARIO: a link opened by an account the server could not prove — a forwarded link included — sends nothing and asks for the Connect click. */
it("asks any other account to connect", () => {
  const page = render(false);
  expect(state.sent).toEqual([]);
  expect(page.textContent).toContain("Connect");
});
