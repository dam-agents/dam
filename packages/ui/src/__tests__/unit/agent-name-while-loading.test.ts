// @vitest-environment happy-dom
// TEST_OVERVIEW: A chat opened by its address is on screen before the Agent list arrives. The loading screen names the Agent as soon as any read brings its name, and until then shows no name rather than the Agent's id.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";

import { TooltipProvider } from "../../components/ui/tooltip.js";
import { useAgentName } from "../../modules/agents/api/queries.js";
import { AgentUnavailableOverlay } from "../../modules/agents/components/agent-unavailable-overlay.js";
import { trpc } from "../../trpc.js";

const ID = "agent-8f819621f0bfd3b9";

function LoadingScreen() {
  return createElement(AgentUnavailableOverlay, {
    agent: null,
    display: null,
    name: useAgentName(ID),
    onBack: () => {},
  });
}

function render(client: QueryClient): string {
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(TooltipProvider, null, createElement(LoadingScreen)),
    ),
  );
}

// TEST_SCENARIO: neither read has answered, so the screen shows no name and no id; then the Agent's own read answers while the list is still on its way, and the screen shows the name.
test("the loading screen shows the agent's name, never its id", () => {
  const client = new QueryClient();
  const before = render(client);
  expect(before).toContain("Loading agent…");
  expect(before).not.toContain(ID);

  client.setQueryData(trpc.agents.get.queryKey({ id: ID }), {
    id: ID,
    name: "Code Guardian",
  } as never);
  const named = render(client);
  expect(named).toContain("Code Guardian");
  expect(named).not.toContain(ID);
});
