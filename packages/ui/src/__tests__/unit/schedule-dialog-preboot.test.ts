// @vitest-environment happy-dom
// TEST_OVERVIEW: Creating a schedule on a never-booted agent whose chat default names a profile. The dialog must not silently preselect that hidden profile while the agent is not yet routed, so Save submits an empty profile and creates the schedule cleanly.
import type { ProfileWithUsage } from "api-server-api";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useForm } from "react-hook-form";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "../../components/ui/tooltip.js";
import { ScheduleDialog } from "../../modules/schedules/forms/schedule-dialog.js";

const state = vi.hoisted(() => ({
  routed: false,
  chatProfileId: "p1" as string | null,
  submitted: null as Record<string, unknown> | null,
}));

const profileWithSubagent: ProfileWithUsage = {
  id: "p1",
  name: "Default",
  harness: "claude-code",
  providerTemplate: "curve-bender-deployment",
  model: "cb/rits/deepseek-ai/DeepSeek-V4.1-Flash-1017",
  settings: {},
  subagent: {
    providerTemplate: "curve-bender-deployment",
    model: "cb/rits/zai-org/glm-5-3",
  },
  usage: { agents: 1, channels: 0, schedules: 0 },
  availability: { available: true, reason: null, attachable: false },
};

vi.mock("../../store.js", () => ({
  useStore: (select: (s: unknown) => unknown) =>
    select({ showConfirm: vi.fn() }),
}));
vi.mock("../../hooks/use-guarded-close.js", () => ({
  useGuardedClose: (_unsaved: boolean, onClose: () => void) => onClose,
}));
vi.mock("../../modules/agents/api/harness-config.js", () => ({
  useHarnessConfigStatus: () => ({
    data: {
      modelRouter: state.routed,
      harnesses: state.routed ? [{ name: "claude-code" }] : null,
    },
  }),
}));
vi.mock("../../modules/schedules/api/queries.js", () => ({
  useSchedules: (agentId: string | null) => ({ data: agentId ? [] : [] }),
}));
vi.mock("../../modules/profiles/api/queries.js", () => ({
  useProfiles: (agentId: string | null) => ({
    data: agentId ? [profileWithSubagent] : [],
  }),
}));
vi.mock("../../modules/sessions/api/session-pair.js", () => ({
  useSessionDefaults: (agentId: string | null) => ({
    data: agentId ? { chatProfileId: state.chatProfileId } : undefined,
  }),
}));
vi.mock("../../modules/schedules/api/mutations.js", () => ({
  useDeleteSchedule: () => ({ mutate: vi.fn() }),
}));
vi.mock("../../modules/schedules/forms/schedule-fields.js", () => ({
  ScheduleChoicesField: () => null,
  ScheduleSessionTitleField: () => null,
}));

interface FormValues {
  name: string;
  task: string;
  harness: string;
  model: string;
  settings: Record<string, string>;
  profile: string;
  platformSubagentProfile: string;
  sessionTitle: string;
}

function Harness() {
  const form = useForm<FormValues>({
    defaultValues: {
      name: "Morning check",
      task: "Check status",
      harness: "",
      model: "",
      settings: {},
      profile: "",
      platformSubagentProfile: "",
      sessionTitle: "",
    },
  });
  return createElement(
    TooltipProvider,
    null,
    createElement(ScheduleDialog<FormValues>, {
      agentId: "agent-preboot",
      title: "New schedule",
      form,
      onValid: (values) => {
        state.submitted = values as unknown as Record<string, unknown>;
      },
      onClose: () => {},
      showSessionFields: true,
      namePlaceholder: "Name",
      submitLabel: "Save",
      pendingLabel: "Saving",
      pending: false,
      deleteCopy: {
        noun: "schedule",
        buttonLabel: "Delete",
        body: "",
        confirmLabel: "Delete",
      },
    }),
  );
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  container?.remove();
  container = null;
  state.routed = false;
  state.chatProfileId = "p1";
  state.submitted = null;
});

describe("ScheduleDialog profile preselection on a pre-boot agent", () => {
  // TEST_SCENARIO: a never-booted agent already holds a chat profile with a sub-agent, while its schedule form hides profile selection until first boot; opening and saving the dialog must leave profile empty rather than silently submitting the hidden chat profile.
  it("does not silently preselect the chat profile when !routed", async () => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    act(() => root!.render(createElement(Harness)));

    const form = container.querySelector("form")!;
    await act(async () => {
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
    });

    expect(state.submitted).not.toBeNull();
    expect(state.submitted?.profile).toBe("");
  });

  // TEST_SCENARIO: once the agent is routed, the dialog still preselects the agent's chat profile as before.
  it("preselects the chat profile once routed", async () => {
    state.routed = true;
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    act(() => root!.render(createElement(Harness)));

    const form = container.querySelector("form")!;
    await act(async () => {
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
    });

    expect(state.submitted?.profile).toBe("p1");
  });
});
