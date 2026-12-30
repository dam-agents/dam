// TEST_OVERVIEW: The classic sidebar marks unread work once, with a text equivalent: an unread Session row by its bold title, and the row of an Agent with an unread Session by text a screen reader hears, with no dot. An Activity row names its Agent with the Agent's avatar beside the name. An Agent row whose Sessions are closed is not highlighted when its chat shows a Session. A revealed Agent row makes room for its actions, and a filtered row keeps the filter icon at the right end. An Agent that a limit stopped shows a red dot, named by its label; the unread text stays for screen readers.
import { SessionMode, SessionType } from "api-server-api";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "../../components/ui/tooltip.js";
import type { AgentView, SessionView } from "../../types.js";

vi.stubGlobal("window", new EventTarget());

vi.mock("../../modules/agents/api/queries.js", () => ({
  useAgent: () => null,
  useAgentsList: () => [],
}));
vi.mock(
  "../../modules/changes/components/session-repository-badges.js",
  () => ({
    SessionRepositoryBadges: () => null,
  }),
);
vi.mock("../../modules/agents/contexts/outside-content-context.js", () => ({
  AgentContentScope: ({ children }: { children: unknown }) => children,
}));
vi.mock("../../modules/agents/hooks/use-auto-wake-on-sidebar-open.js", () => ({
  useAutoWakeOnSidebarOpen: () => {},
}));
vi.mock("../../modules/agents/hooks/use-order-drag.js", () => ({
  useOrderDrag: () => ({ dragProps: {}, indicator: null }),
}));

const { SidebarAgentRow } =
  await import("../../modules/agents/components/sidebar-agent-row.js");
const { SessionRow } =
  await import("../../modules/sessions/components/session-row.js");

const agent = {
  id: "a-1",
  name: "Reviewer",
  avatar: null,
  state: "running",
  access: { role: "owner", editors: [] },
} as unknown as AgentView;

const agentRow = (props: {
  viewing: boolean;
  selected: boolean;
  filtered?: boolean;
  unread?: boolean;
  stopped?: string | null;
}) =>
  renderToStaticMarkup(
    createElement(
      TooltipProvider,
      null,
      createElement(SidebarAgentRow, {
        orderScope: "own",
        agent,
        current: false,
        unread: true,
        orderReady: true,
        onMove: () => {},
        onStep: () => {},
        onSelect: () => {},
        onOpenPeople: () => {},
        actions: null,
        filtered: false,
        ...props,
      }),
    ),
  );

const STOPPED =
  "Stopped by a limit: Agent limit. $0.00 left today, calls stop until 1:00 AM.";

describe("stopped marker", () => {
  it("TEST_SCENARIO: an Agent that a limit stopped shows a red dot labelled with the limit, and no blue dot though it has unread Sessions, which a screen reader still hears", () => {
    const html = agentRow({
      viewing: false,
      selected: false,
      unread: true,
      stopped: STOPPED,
    });
    expect(html).toMatch(
      /role="img" aria-label="Stopped by a limit: Agent limit\./,
    );
    expect(html).toContain("bg-danger");
    expect(html).not.toContain("bg-accent");
    expect(html).toContain("(unread)");
  });

  it("TEST_SCENARIO: an Agent that no limit stopped shows no red dot", () => {
    const html = agentRow({ viewing: false, selected: false, stopped: null });
    expect(html).not.toContain("bg-danger");
  });
});

describe("unread markers", () => {
  it("TEST_SCENARIO: an unread Session row is marked by its bold title alone, with no blue dot, and says so to a screen reader", () => {
    const html = renderToStaticMarkup(
      createElement(SessionRow, {
        session: {
          agentId: "a-1",
          sessionId: "s-1",
          title: "Fix the build",
          type: SessionType.Regular,
          mode: SessionMode.Chat,
        } as unknown as SessionView,
        active: false,
        working: false,
        needsApproval: false,
        unread: true,
        onResume: () => {},
        onRename: () => {},
        onDelete: () => {},
      }),
    );
    expect(html).toContain("font-semibold");
    expect(html).not.toContain("bg-accent");
    expect(html).toContain("(unread)");
  });

  it("TEST_SCENARIO: an Agent with an unread Session shows no blue dot, since the Session's bold title marks it, and says so to a screen reader", () => {
    for (const html of [
      agentRow({ viewing: false, selected: false }),
      agentRow({ viewing: true, selected: true }),
    ]) {
      expect(html).not.toContain("bg-accent");
      expect(html).toContain("(unread)");
    }
  });

  it("TEST_SCENARIO: an Agent with no unread Session says nothing about unread to a screen reader", () => {
    expect(
      agentRow({ viewing: false, selected: false, unread: false }),
    ).not.toContain("(unread)");
  });

  it("TEST_SCENARIO: an Agent the sidebar is not narrowed to is not highlighted and keeps its actions hidden until hover", () => {
    expect(agentRow({ viewing: false, selected: false })).not.toContain(
      "opacity-100 pr-",
    );
    expect(agentRow({ viewing: false, selected: false })).not.toContain(
      'aria-current="page"',
    );
    expect(agentRow({ viewing: true, selected: true })).toContain("pr-[34px]");
  });

  it("TEST_SCENARIO: an unselected Agent whose actions show because it has focus or an open menu makes room for them", () => {
    const html = agentRow({ viewing: false, selected: false });
    for (const reveal of [
      "group-hover/agent",
      "group-focus-within/agent",
      "group-has-[[data-state=open]]/agent",
    ]) {
      expect(html).toContain(`${reveal}:pr-[34px]`);
    }
  });

  const filteredMarkClass = (html: string) =>
    /<span data-testid="sidebar-agent-filtered" title="Sessions filtered" class="([^"]*)"/.exec(
      html,
    )?.[1] ?? "";

  it("TEST_SCENARIO: an Agent with a saved session filter shows a filter mark, so the user knows its agent view opens filtered", () => {
    const html = agentRow({ viewing: false, selected: false, filtered: true });
    expect(html).toContain('data-testid="sidebar-agent-filtered"');
    expect(html).toContain("(sessions filtered)");
    expect(agentRow({ viewing: false, selected: false })).not.toContain(
      "sidebar-agent-filtered",
    );
  });

  it("TEST_SCENARIO: the filter mark makes room for the actions on an unselected Agent and stays on the selected one", () => {
    expect(
      filteredMarkClass(
        agentRow({ viewing: false, selected: false, filtered: true }),
      ),
    ).toContain("group-hover/agent:hidden");
    expect(
      filteredMarkClass(
        agentRow({ viewing: true, selected: true, filtered: true }),
      ),
    ).not.toContain("group-hover/agent:hidden");
  });
});

describe("a Session row in All agents", () => {
  it("TEST_SCENARIO: the row names its Agent, with the Agent's avatar beside the name, before the time", () => {
    const html = renderToStaticMarkup(
      createElement(SessionRow, {
        session: {
          agentId: "a-1",
          sessionId: "s-1",
          title: "Fix the build",
          type: SessionType.Regular,
          mode: SessionMode.Chat,
          createdAt: "2026-10-20T08:00:00Z",
        } as unknown as SessionView,
        agent: { name: "Reviewer", avatar: null },
        active: false,
        working: false,
        needsApproval: false,
        onResume: () => {},
        onRename: () => {},
        onDelete: () => {},
      }),
    );
    expect(html).toMatch(
      /data-testid="session-agent"[^]*data-testid="agent-avatar"[^]*Reviewer/,
    );
  });
});
