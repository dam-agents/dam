// TEST_OVERVIEW: the schedule form's Model field on a sleeping agent. On a routed runtime the model list comes from the api-server's catalog, so a sleeping agent's models are listed; an agent that never reported its harnesses, and the old runtime, whose list is read from the running agent, offer to start it instead of a picker with nothing in it, and list the models once it is up.
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { useForm } from "react-hook-form";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ScheduleChoicesField } from "../../modules/schedules/forms/schedule-fields.js";

const state = vi.hoisted(() => ({
  routed: true,
  hasRun: true,
  operable: false,
  comingUp: false,
  harnesses: [
    {
      name: "codex",
      harnessConfig: true,
      sessionModel: true,
      sessionSettings: [],
    },
  ] as unknown[] | null,
}));

vi.mock("@/components/ui/tooltip", () => ({
  HintTooltip: ({ children }: { children: ReactNode }) => children,
}));

vi.mock("../../modules/sessions/components/session-pair-picker.js", () => ({
  SessionPairPicker: (props: { target?: { label: string } }) =>
    createElement("output", { "data-picker": props.target?.label }),
}));

vi.mock("../../store.js", () => ({
  useStore: (select: (store: unknown) => unknown) =>
    select({ showConfirm: vi.fn(), navigateToSandboxHome: vi.fn() }),
}));

vi.mock("../../modules/profiles/api/queries.js", () => ({
  useProfiles: () => ({ data: [] }),
}));

vi.mock("../../modules/profiles/hooks/use-profile-attach.js", () => ({
  useProfileAttach: () => ({
    attach: async () => "conn-attached",
    manage: () => {},
  }),
}));

vi.mock("../../modules/agents/api/harness-config.js", () => ({
  useHarnessConfigStatus: () => ({
    data: {
      modelRouter: state.routed,
      sessionModel: true,
      defaultHarness: "codex",
      harnesses: state.harnesses,
    },
  }),
  useResolvedHarnessConfig: () => ({ hasRun: state.hasRun }),
}));

vi.mock("../../modules/agents/api/queries.js", () => ({
  useIsAgentOperable: () => state.operable,
}));

vi.mock("../../modules/agents/hooks/use-operable-state.js", () => ({
  useOperableState: () => ({
    operable: state.operable,
    comingUp: state.comingUp,
  }),
}));

vi.mock("../../modules/agents/hooks/use-auto-wake-on-open.js", () => ({
  useAutoWakeOnOpen: () => {},
}));
vi.mock("../../modules/agents/hooks/use-wake-agent.js", () => ({
  useWakeAgent: () => ({ wake: vi.fn(), isPending: false }),
}));

vi.mock("../../modules/sessions/api/session-pair.js", () => ({
  useSessionDefaults: () => ({ data: undefined }),
  useHarnessCatalog: () => ({
    data: {
      harnesses: [
        { name: "codex", displayName: "Codex", providers: ["openai"] },
      ],
    },
  }),
  useHarnessCatalogModels: () => ({
    data: state.routed
      ? {
          harness: "codex",
          routed: true,
          providers: [
            {
              connectionId: "oai",
              alias: "openai",
              template: "openai",
              displayName: "OpenAI",
              status: "listed",
              listedAt: null,
              models: [
                {
                  name: "openai/gpt-5.5",
                  upstreamId: "gpt-5.5",
                  contextWindow: null,
                  maxOutputTokens: null,
                  reasoning: null,
                  vision: null,
                  prices: null,
                  source: { limits: "none", prices: "none" },
                },
              ],
            },
          ],
        }
      : undefined,
    operable: state.operable,
  }),
  useHarnessConfigured: () => undefined,
  useGrantProvider: () => ({ grant: vi.fn(), pending: false }),
  useProviderConnections: () => ({
    granted: [{ id: "oai", name: "OpenAI", type: "openai" }],
    owned: [],
    loaded: true,
  }),
}));

vi.mock("../../modules/schedules/api/session-model.js", () => ({
  useScheduleDefault: () => ({ data: undefined }),
}));

interface Choices {
  harness: string;
  model: string;
  settings: Record<string, string>;
  profile: string;
  platformSubagentProfile: string;
}

function Field() {
  const { control } = useForm<Choices>({
    defaultValues: {
      harness: "",
      model: "",
      settings: {},
      profile: "",
      platformSubagentProfile: "",
    },
  });
  return createElement(ScheduleChoicesField<Choices>, {
    agentId: "agent",
    control,
    migrationNote: null,
  });
}

const render = () => renderToStaticMarkup(createElement(Field));

describe("the schedule form's model on a sleeping agent", () => {
  afterEach(() => {
    state.routed = true;
    state.hasRun = true;
    state.operable = false;
    state.comingUp = false;
  });

  // TEST_SCENARIO: On a routed runtime the catalog needs no running agent, so a sleeping agent's schedule offers the chat's picker, with no start button.
  it("lists the models of a sleeping agent on a routed runtime", () => {
    const asleep = render();
    expect(asleep).toContain('data-picker="Schedule harness and model"');
    expect(asleep).not.toContain("Start agent to edit");
  });

  // TEST_SCENARIO: A new agent that never ran has reported no harnesses; the field still offers the start rather than a picker with nothing to pick or an outdated notice.
  it("offers to start an agent that never ran", () => {
    state.harnesses = null;
    state.hasRun = false;
    state.routed = false;
    try {
      const html = render();
      expect(html).toContain("Start agent to edit");
      expect(html).not.toContain("Update this agent&#x27;s image");
    } finally {
      state.harnesses = [
        {
          name: "codex",
          harnessConfig: true,
          sessionModel: true,
          sessionSettings: [],
        },
      ];
    }
  });

  // TEST_SCENARIO: A booted runtime without the Model Router degrades to a read-only upgrade notice instead of offering model selection.
  it("shows a read-only upgrade notice on a runtime without the Model Router", () => {
    state.routed = false;
    const html = render();
    expect(html).toContain("Update this agent&#x27;s image to change models.");
    expect(html).not.toContain('data-picker="Schedule harness and model"');
  });

  // TEST_SCENARIO: Once the agent is up, the picker is back.
  it("shows the model picker once the agent is up", () => {
    state.operable = true;
    const html = render();
    expect(html).toContain('data-picker="Schedule harness and model"');
    expect(html).not.toContain("Start agent to edit");
  });
});
