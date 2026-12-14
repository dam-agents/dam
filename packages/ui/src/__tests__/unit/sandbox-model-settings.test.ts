// @vitest-environment happy-dom
// @vitest-environment happy-dom
// TEST_OVERVIEW: the Setup page's Model settings panel on a single-harness agent. A booted runtime without Model Router replaces the editable model dropdown with a read-only upgrade notice while keeping other options readable; a routed runtime keeps the editable model picker.
import type { HarnessConfigCatalog } from "agent-runtime-api";
import { createElement, Fragment, type PropsWithChildren } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SandboxModelSettings } from "../../modules/sandboxes/components/sandbox-model-settings.js";

const catalog: HarnessConfigCatalog = {
  options: [
    {
      id: "model",
      name: "Model",
      category: "model",
      choices: [{ value: "sonnet", name: "Sonnet" }],
    },
    {
      id: "mode",
      name: "Mode",
      category: "mode",
      choices: [{ value: "auto", name: "Auto" }],
    },
  ],
};

const state = vi.hoisted(() => ({
  modelRouter: false,
  hasRun: true,
  model: "sonnet" as string | null,
}));

vi.mock("@/components/ui/dropdown-menu", () => {
  const pass = ({ children }: PropsWithChildren) =>
    createElement(Fragment, null, children);
  return {
    DropdownMenu: pass,
    DropdownMenuTrigger: pass,
    DropdownMenuContent: pass,
    DropdownMenuRadioGroup: pass,
    DropdownMenuRadioItem: pass,
  };
});

vi.mock("../../modules/agents/hooks/use-operable-state.js", () => ({
  useOperableState: () => ({ operable: true, comingUp: false }),
}));

vi.mock("../../modules/agents/api/harness-config.js", () => ({
  useHarnessConfigStatus: () => ({
    data: {
      supported: true,
      catalog,
      sessionModel: false,
      modelRouter: state.modelRouter,
      followsDefaults: false,
      defaultHarness: null,
      harnesses: null,
    },
    isPending: false,
  }),
  useResolvedHarnessConfig: () => ({
    values: {
      model: state.model,
      mode: "auto",
      configOptions: {},
      availableModels: null,
    },
    origin: "live",
    capturedAt: null,
    hasRun: state.hasRun,
    modelsPaired: true,
    pending: false,
  }),
  useApplyHarnessConfig: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock("../../modules/sandboxes/hooks/use-harness-config-draft.js", () => ({
  useHarnessConfigDraft: () => ({
    dirty: false,
    valueOf: (field: string) => (field === "model" ? state.model : "auto"),
    set: vi.fn(),
    buildInput: vi.fn(),
    commit: vi.fn(),
    discard: vi.fn(),
  }),
}));

describe("SandboxModelSettings on a booted single-harness agent", () => {
  afterEach(() => {
    state.modelRouter = false;
    state.hasRun = true;
    state.model = "sonnet";
  });

  // TEST_SCENARIO: a booted pre-Model-Router single-harness agent replaces the editable model picker with a read-only upgrade notice while keeping non-model options.
  it("renders a read-only upgrade notice in place of the editable model picker when !modelRouter", () => {
    const html = renderToStaticMarkup(
      createElement(SandboxModelSettings, { agentId: "agent-1" }),
    );
    expect(html).toContain(
      "sonnet · Update this agent&#x27;s image to change models.",
    );
    expect(html).not.toContain('aria-label="Model"');
    expect(html).toContain('aria-label="Mode"');
  });

  // TEST_SCENARIO: a routed runtime keeps the editable model picker.
  it("keeps the editable model picker when modelRouter is true", () => {
    state.modelRouter = true;
    const html = renderToStaticMarkup(
      createElement(SandboxModelSettings, { agentId: "agent-1" }),
    );
    expect(html).toContain('aria-label="Model"');
    expect(html).not.toContain("Update this agent&#x27;s image");
  });
});
