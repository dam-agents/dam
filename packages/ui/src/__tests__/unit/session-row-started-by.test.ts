// TEST_OVERVIEW: a Session row of a sub-agent whose parent started the Session names the parent there, by the name the viewer lists it under, or "An agent" when the viewer does not list it; never by its id.
import { SessionMode, SessionType } from "api-server-api";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({ agents: [] as unknown[] }));

vi.hoisted(() => vi.stubGlobal("window", new EventTarget()));
vi.mock("../../store.js", () => ({
  useStore: (select: (s: unknown) => unknown) =>
    select({ drafts: {}, pendingPermissions: [] }),
}));
vi.mock("../../modules/agents/api/queries.js", () => ({
  useAgent: (id: string | null) =>
    (fake.agents as { id: string }[]).find((a) => a.id === id) ?? null,
  useAgentsList: () => [],
}));

const { SessionRow } =
  await import("../../modules/sessions/components/session-row.js");

const PARENT_ID = "agent-00000000000000p1";
const subAgent = {
  id: "agent-00000000000000s1",
  name: "tester",
  parentId: PARENT_ID,
  access: { role: "owner", editors: [], permissions: [] },
};

function render() {
  return renderToStaticMarkup(
    createElement(SessionRow, {
      session: {
        agentId: subAgent.id,
        sessionId: "s1",
        mode: SessionMode.Chat,
        type: SessionType.Regular,
        title: "Run the tests",
        createdAt: "2026-10-20T00:00:00Z",
        repositories: [],
        startedBy: { sub: PARENT_ID },
      } as never,
      active: false,
      working: false,
      needsApproval: false,
      onResume: () => {},
      onRename: () => {},
      onDelete: () => {},
    }),
  );
}

// TEST_SCENARIO: the owner lists the parent, so the row names it "builder".
it("names the parent that started the Session", () => {
  fake.agents = [subAgent, { id: PARENT_ID, name: "builder" }];
  const row = render();
  expect(row).toContain("builder");
  expect(row).not.toContain(PARENT_ID);
});

// TEST_SCENARIO: a viewer who does not list the parent reads "An agent", not its id.
it("names a parent the viewer does not list as an agent", () => {
  fake.agents = [subAgent];
  const row = render();
  expect(row).toContain("An agent");
  expect(row).not.toContain(PARENT_ID);
});
