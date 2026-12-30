// @vitest-environment happy-dom
// TEST_OVERVIEW: A sealed artifact reports `artifact.blocked` when the browser blocked something it loads from another site. The preview takes the report only from its own frame, and the artifact panel then shows one line above the frame, outside the artifact. The line tells the owner to ask the publishing Agent, or, with no such Agent, to edit the source or upload a fixed file. The line belongs to the version on screen and goes away when the owner switches to another version.
import { ARTIFACT_BLOCKED_TYPE, type LibraryArtifact } from "api-server-api";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "../../components/ui/tooltip.js";

const fake = vi.hoisted(() => ({
  artifact: null as unknown,
  agents: undefined as
    undefined | { list: { id: string }[]; shared: { id: string }[] },
  onBlocked: undefined as undefined | (() => void),
  changeVersion: undefined as undefined | ((version: number) => void),
}));

vi.mock("../../modules/artifacts/api/queries.js", () => ({
  useArtifact: () => ({
    data: fake.artifact,
    isPending: false,
    isError: false,
    refetch: async () => {},
  }),
  useArtifactVersions: () => ({ data: undefined }),
  useArtifactContent: () => ({ data: undefined, isLoading: false }),
  useArtifactPreview: () => ({
    data: { html: "<p>hi</p>", sealed: false, staticPage: false },
    isLoading: false,
  }),
  useArtifactPageState: () => ({ data: undefined }),
}));
vi.mock("../../modules/artifacts/api/mutations.js", () => ({
  useDeleteArtifact: () => ({ mutate: vi.fn() }),
  useSaveArtifactContent: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useSendArtifactPrompt: () => ({ mutateAsync: vi.fn() }),
  useCallAgentApi: () => ({ mutateAsync: vi.fn() }),
}));
vi.mock("../../modules/agents/api/queries.js", () => ({
  useAgents: () => ({ data: fake.agents }),
  findAgent: (
    data: { list: { id: string }[]; shared: { id: string }[] },
    id: string,
  ) => [...data.list, ...data.shared].find((a) => a.id === id) ?? null,
  useAgentsList: () => fake.agents?.list ?? [],
  useAgent: () => null,
  cachedAgent: () => undefined,
  useIsAgentOperable: () => true,
}));
vi.mock("../../modules/artifacts/components/version-switcher.js", () => ({
  VersionSwitcher: (props: { onChange: (version: number) => void }) => {
    fake.changeVersion = props.onChange;
    return null;
  },
}));

const { ArtifactPanel } =
  await import("../../modules/artifacts/components/artifact-panel.js");

function artifact(overrides: Partial<LibraryArtifact> = {}): LibraryArtifact {
  return {
    id: "art-1",
    title: "Team report",
    slug: "team-report",
    kind: "html",
    contentType: "text/html",
    fileName: "report.html",
    sizeBytes: 9,
    version: 2,
    folderId: null,
    sourcePath: null,
    icon: null,
    description: null,
    agentId: "agent-1",
    visibility: "private",
    interactive: false,
    expiresAt: null,
    viewCount: 0,
    shareUrl: null,
    viewers: [],
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-02T00:00:00.000Z",
    ...overrides,
  };
}

const LEAD = "Some content was blocked because it loads from another site.";

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

function render() {
  act(() =>
    root.render(
      createElement(
        TooltipProvider,
        null,
        createElement(ArtifactPanel, { artifactId: "art-1", agentId: null }),
      ),
    ),
  );
}

function frame(): HTMLIFrameElement {
  const found = host.querySelector("iframe");
  if (!found) throw new Error("the panel shows no frame");
  return found;
}

function report(
  source: MessageEventSource | null,
  data: unknown = {
    type: ARTIFACT_BLOCKED_TYPE,
  },
) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { source, data }));
  });
}

function notice(): string | null {
  const status = [...host.querySelectorAll('[role="status"]')].find((el) =>
    el.textContent?.includes(LEAD),
  );
  return status?.textContent ?? null;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  fake.artifact = artifact();
  fake.agents = { list: [{ id: "agent-1" }], shared: [] };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe("the owner's blocked notice", () => {
  // TEST_SCENARIO: an artifact that needs nothing from outside never reports, so the panel shows no line.
  it("shows no line while the page reports nothing", () => {
    render();
    expect(notice()).toBeNull();
  });

  // TEST_SCENARIO: an Agent published the artifact, so the line tells the owner to ask that Agent to fix it, above the frame.
  it("tells the owner to ask the agent when its frame reports a block", () => {
    render();
    report(frame().contentWindow);
    expect(notice()).toBe(`${LEAD} Ask the agent to fix it.`);
    const line = [...host.querySelectorAll('[role="status"]')].find((el) =>
      el.textContent?.includes(LEAD),
    )!;
    expect(
      line.compareDocumentPosition(frame()) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  // TEST_SCENARIO: an uploaded artifact has no publishing Agent, so the line does not mention one.
  it("tells the owner to edit or upload for an artifact with no agent", () => {
    fake.artifact = artifact({ agentId: null });
    render();
    report(frame().contentWindow);
    expect(notice()).toBe(`${LEAD} Edit the source or upload a fixed file.`);
  });

  // TEST_SCENARIO: the publishing Agent was deleted, so it is no longer among the owner's Agents and cannot fix the page; no other Agent may republish it.
  it("tells the owner to edit or upload when the agent is gone", () => {
    fake.agents = { list: [{ id: "agent-2" }], shared: [] };
    render();
    report(frame().contentWindow);
    expect(notice()).toBe(`${LEAD} Edit the source or upload a fixed file.`);
  });

  // TEST_SCENARIO: any window can post to the app, so a report from another window, or another message from the frame, shows no line.
  it("takes the report only from its own frame", () => {
    render();
    report(window);
    report(null);
    report(frame().contentWindow, { type: "artifact.size", height: 10 });
    report(frame().contentWindow, null);
    expect(notice()).toBeNull();
  });

  // TEST_SCENARIO: the line belongs to the version on screen; switching to another version removes it until that version's page reports a block of its own.
  it("removes the line when the owner switches to another version", () => {
    render();
    report(frame().contentWindow);
    expect(notice()).not.toBeNull();
    act(() => fake.changeVersion?.(1));
    expect(notice()).toBeNull();
  });
});
