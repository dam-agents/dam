// @vitest-environment happy-dom
// TEST_OVERVIEW: The docked artifact preview tells a state of the library apart from a failure to load it. An artifact that is gone, or one another owner holds, answers `NOT_FOUND`: the preview says there is no such artifact, as the address `/artifacts/<id>` promises, and offers no retry, because retrying cannot make it appear. Any other failure keeps the retry.
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "../../components/ui/tooltip.js";
import { artifactMissing } from "../../modules/artifacts/lib/load-failure.js";

const failure = vi.hoisted(() => ({
  error: undefined as unknown,
  data: undefined as unknown,
  dockDirty: false,
  refetch: (): void => {},
}));

vi.mock("../../store.js", () => ({
  useStore: (select: (s: Record<string, unknown>) => unknown) =>
    select({
      dock: { kind: "artifact", id: "a-1" },
      setDock: vi.fn(),
      dockEdit: false,
      dockDirty: failure.dockDirty,
      setDockEdit: vi.fn(),
      setDockDirty: vi.fn(),
      confirmDockDiscard: async () => true,
    }),
}));
vi.mock("../../modules/sessions/components/side-panel-close-button.js", () => ({
  SidePanelCloseButton: () => null,
}));
vi.mock("../../modules/artifacts/api/queries.js", () => ({
  useArtifact: () => ({
    data: failure.data,
    isPending: false,
    isError: true,
    error: failure.error,
    refetch: failure.refetch,
  }),
  useArtifactVersions: () => ({ data: undefined }),
  useArtifactContent: () => ({ data: undefined, isLoading: false }),
  useArtifactPreview: () => ({ data: undefined, isLoading: false }),
  useArtifactPageState: () => ({ data: undefined }),
}));
vi.mock("../../modules/artifacts/hooks/use-artifact-editor.js", () => ({
  useArtifactEditor: () => ({
    dirty: false,
    editing: false,
    editable: false,
    draft: "",
    setDraft: vi.fn(),
    save: vi.fn(),
    cancelEdit: vi.fn(),
    startEdit: vi.fn(),
    confirmDiscard: async () => true,
  }),
}));
vi.mock("../../modules/artifacts/hooks/use-artifact-session-prompt.js", () => ({
  useArtifactSessionPrompt: () => undefined,
}));
vi.mock("../../modules/artifacts/hooks/use-confirm-delete-artifact.js", () => ({
  useConfirmDeleteArtifact: () => vi.fn(),
}));
vi.mock("../../modules/artifacts/hooks/use-start-artifact-session.js", () => ({
  useStartArtifactSession: () => ({ available: false, start: vi.fn() }),
}));
vi.mock("../../modules/agents/api/queries.js", () => ({
  useAgent: () => null,
  useIsAgentOperable: () => true,
}));

const { DockedArtifactPanel } =
  await import("../../modules/artifacts/components/docked-artifact-panel.js");

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  failure.error = undefined;
  failure.data = undefined;
  failure.dockDirty = false;
});

const render = async (error: unknown) => {
  failure.error = error;
  await act(async () => {
    root.render(
      createElement(
        TooltipProvider,
        null,
        createElement(DockedArtifactPanel, { agentId: null }),
      ),
    );
  });
  return host.textContent ?? "";
};

describe("the docked preview of an artifact that is not there", () => {
  // TEST_SCENARIO: the artifact is deleted or belongs to someone else, which the query reports as NOT_FOUND; the dock says so and offers no retry.
  it("says there is no such artifact for NOT_FOUND", async () => {
    const text = await render({
      data: { code: "NOT_FOUND" },
      message: "artifact not found",
    });

    expect(text).toContain("Artifact not found");
    expect(text).not.toContain("Retry");
  });

  // TEST_SCENARIO: the artifact was deleted while it was open here — the live hint re-reads it, the read answers NOT_FOUND, and the query still holds the last good copy. The preview must read the answer, not the copy: no title actions, no version switcher, and the missing-artifact message.
  it("reads NOT_FOUND over the copy it still holds", async () => {
    failure.data = {
      id: "a-1",
      title: "qa-qft-page",
      version: 2,
      kind: "page",
      visibility: "private",
    } as never;

    const text = await render({
      data: { code: "NOT_FOUND" },
      message: "artifact not found",
    });

    expect(text).not.toContain("qa-qft-page");
    expect(text).toContain("Artifact not found");
  });

  // TEST_SCENARIO: the same deletion while the artifact holds an unsaved edit keeps the panel on the artifact, because a draft that vanishes is worse than a title the server has already dropped.
  it("keeps an unsaved edit on screen when the artifact is gone", async () => {
    failure.dockDirty = true;
    failure.data = {
      id: "a-1",
      title: "qa-qft-page",
      version: 2,
      kind: "page",
      visibility: "private",
    } as never;

    const text = await render({
      data: { code: "NOT_FOUND" },
      message: "artifact not found",
    });

    expect(text).toContain("qa-qft-page");
    expect(text).not.toContain("Artifact not found");
  });

  // TEST_SCENARIO: a failure to reach the api-server is not a missing artifact, so the preview names the failure and keeps the retry.
  it("keeps the retry for a real failure", async () => {
    const text = await render({ data: { code: "INTERNAL_SERVER_ERROR" } });

    expect(text).toContain("Couldn't load the artifact");
    expect(text).toContain("Retry");
  });
});

describe("artifactMissing", () => {
  it("reads only the NOT_FOUND code as a missing artifact", () => {
    expect(artifactMissing({ data: { code: "NOT_FOUND" } })).toBe(true);
    expect(artifactMissing({ data: { code: "INTERNAL_SERVER_ERROR" } })).toBe(
      false,
    );
    expect(artifactMissing({ data: null })).toBe(false);
    expect(artifactMissing(new Error("network"))).toBe(false);
    expect(artifactMissing(undefined)).toBe(false);
  });
});
