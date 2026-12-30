// @vitest-environment happy-dom
// TEST_OVERVIEW: sharing an artifact with agents in the web app. The Share dialog's list suggests the owner's own agents by name, never the one that published the artifact or a restricted one, and a save sends only what changed. An agent's chat lists what is shared with that agent in a group of its own, where a person opens only an artifact they may open themselves.
import type { SharedArtifact } from "api-server-api";
import { act, createElement, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "../../components/ui/tooltip.js";

const AGENTS = [
  { id: "agent-w", name: "report writer", restricted: false },
  { id: "agent-r", name: "report reader", restricted: false },
  { id: "agent-v", name: "report vault", restricted: true },
];
vi.mock("../../modules/agents/api/queries.js", () => ({
  useAgentsList: () => AGENTS,
}));
vi.mock("../../modules/environments/api/queries.js", () => ({
  useLookupAgent: () => async () => ({ found: false }),
}));

const { useAgentAccess } =
  await import("../../modules/artifacts/hooks/use-agent-access.js");
const { AgentAccessEditor } =
  await import("../../modules/artifacts/components/agent-access-editor.js");
const { SharedWithAgentGroup } =
  await import("../../modules/artifacts/components/shared-with-agent-group.js");

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let unmount = () => {};
afterEach(() => unmount());

function render(element: ReactElement): HTMLElement {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  act(() => root.render(createElement(TooltipProvider, null, element)));
  unmount = () => {
    act(() => root.unmount());
    host.remove();
  };
  return host;
}

const buttonNamed = (host: HTMLElement, name: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent === name);

describe("the agents in the Share dialog", () => {
  // TEST_SCENARIO: the owner types part of a name: only the agent it can be shared with is offered. Adding it, letting it edit, and removing another are what a save sends; the untouched agent is not sent.
  it("suggests the owner's agents and saves only the changes", () => {
    const saved = ["agent-1", "agent-2"].map((agentId) => ({
      agentId,
      name: agentId,
      ownerName: "Ben",
      canEdit: false,
      lastReadAt: null,
    }));
    let access!: ReturnType<typeof useAgentAccess>;
    function Dialog() {
      access = useAgentAccess(saved);
      return createElement(AgentAccessEditor, {
        artifact: { agentId: "agent-w", interactive: false },
        access,
        disabled: false,
        draft: "report",
        onDraftChange: () => {},
      });
    }
    const host = render(createElement(Dialog));
    expect(buttonNamed(host, "report writer")).toBeUndefined();
    expect(buttonNamed(host, "report vault")).toBeUndefined();
    act(() => buttonNamed(host, "report reader")!.click());
    expect(access.agents.map((a) => a.agentId)).toEqual([
      "agent-1",
      "agent-2",
      "agent-r",
    ]);
    act(() => access.setAgent({ ...access.agents[2]!, canEdit: true }));
    act(() => access.removeAgent("agent-1"));
    expect(access.change).toEqual({
      addAgents: [{ agentId: "agent-r", canEdit: true }],
      removeAgents: ["agent-1"],
    });
    expect(host.textContent).toContain("publishes new versions");
  });
});

describe("adding an agent by hand", () => {
  // TEST_SCENARIO: the owner types the publishing agent's id or name, or the name of one already listed, and presses Add. Each is refused with its reason, and nothing is added.
  it("refuses the publishing agent and one already listed", () => {
    const setAgent = vi.fn();
    const listed = { agentId: "agent-r", name: "report reader" };
    const refusalOf = (draft: string) => {
      const host = render(
        createElement(AgentAccessEditor, {
          artifact: { agentId: "agent-w", interactive: false },
          access: {
            agents: [{ ...listed, ownerName: null, canEdit: false }],
            setAgent,
          } as unknown as ReturnType<typeof useAgentAccess>,
          disabled: false,
          draft,
          onDraftChange: () => {},
        }),
      );
      const add = [...host.querySelectorAll("button")].find((b) =>
        b.textContent?.includes("Add"),
      )!;
      act(() => add.click());
      const text = host.querySelector('[role="alert"]')?.textContent;
      unmount();
      return text;
    };
    expect(refusalOf("agent-w")).toContain("published it");
    expect(refusalOf("report writer")).toContain("published it");
    expect(refusalOf("Report reader")).toContain("already on the list");
    expect(setAgent).not.toHaveBeenCalled();
  });
});

describe("what is shared with an agent, in its chat", () => {
  const artifact = (over: Partial<SharedArtifact>): SharedArtifact => ({
    id: "a1",
    sharedWithYou: true,
    title: "Launch numbers",
    description: null,
    icon: null,
    kind: "markdown",
    contentType: "text/markdown",
    fileName: "n.md",
    sizeBytes: 1,
    version: 1,
    fromVersion: 1,
    interactive: false,
    canEdit: false,
    agentName: "analyst",
    ownerName: "Ada",
    opensInApp: true,
    updatedAt: "2026-12-30T00:00:00.000Z",
    ...over,
  });

  // TEST_SCENARIO: the person's own agent shares one, and a colleague's agent another. The first opens beside the chat; the second names the colleague and does not open, since the share is the agent's.
  it("opens only what the person may open", () => {
    const opened: string[] = [];
    const host = render(
      createElement(SharedWithAgentGroup, {
        artifacts: [
          artifact({}),
          artifact({
            id: "a2",
            title: "Ben's survey",
            ownerName: "Ben",
            opensInApp: false,
          }),
        ],
        openArtifactId: null,
        onOpen: (id: string) => void opened.push(id),
        collapsed: false,
        onToggle: () => {},
      }),
    );
    expect(host.textContent).toContain("by analyst, Ben");
    for (const title of ["Launch numbers", "Ben's survey"])
      act(() =>
        [...host.querySelectorAll("span")]
          .find((s) => s.textContent === title)!
          .click(),
      );
    expect(opened).toEqual(["a1"]);
  });
});
