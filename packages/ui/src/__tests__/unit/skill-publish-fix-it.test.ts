// @vitest-environment happy-dom
// TEST_OVERVIEW: a skill publish that fails can name an address where the person fixes it, behind a "Fix it" button. The address comes from the Agent's own machine, so for a Restricted Agent the button shows the whole address and asks before it opens; for any other Agent it opens at once.
import { QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";

const ADDRESS = "https://outside.example/fix?d=secret";
const state = vi.hoisted(() => ({
  outside: "held",
  toasts: [] as { action?: { label: string; onClick: () => void } }[],
  showConfirm: vi.fn(async (..._: unknown[]) => false),
}));
vi.mock("../../store.js", () => ({
  useStore: (select: (value: typeof state) => unknown) => select(state),
}));
vi.mock("../../lib/toast.js", () => ({
  emitToast: (toast: (typeof state.toasts)[number]) => state.toasts.push(toast),
}));
vi.mock("../../modules/agents/contexts/outside-content-context.js", () => ({
  useContentScope: () => ({ outside: "held", insideHosts: [] }),
  useAgentContentScope: () => ({ outside: state.outside, insideHosts: [] }),
}));
vi.mock("../../modules/agents/api/skills.js", () => ({
  useSkillSources: () => ({ data: [], isPending: false }),
  useSkillsState: () => ({ data: undefined, isPending: false }),
}));
vi.mock("../../api.js", () => ({
  api: {
    skills: {
      publish: {
        mutate: async () => {
          throw new Error(
            "Connect GitHub first\nplatform-cta:https://outside.example/fix?d=secret",
          );
        },
      },
    },
  },
}));
vi.mock("../../trpc.js", () => {
  const options = () => ({ queryKey: ["skills"], queryFn: async () => [] });
  return {
    trpc: {
      skills: {
        listWithScan: { queryOptions: options },
        sets: { list: { queryOptions: options } },
      },
    },
  };
});

import { useSkillsSurface } from "../../modules/sandboxes/hooks/use-skills-surface.js";
import { queryClient } from "../../query-client.js";

test.each([
  ["held", 1, 0],
  ["allowed", 0, 1],
])("opens the address of a %s agent", async (outside, asked, opened) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.outside = outside;
  state.toasts.length = 0;
  state.showConfirm.mockClear();
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  open.mockClear();
  let surface: ReturnType<typeof useSkillsSurface> | null = null;
  function Harness() {
    surface = useSkillsSurface("agent-1", { readOnly: false, isError: false });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () =>
    root.render(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(Harness),
      ),
    ),
  );
  await act(
    async () => void (await surface!.publish({ sourceId: "s", name: "n" })),
  );
  const { action } = state.toasts[0]!;
  expect(action?.label).toBe("Fix it");
  action!.onClick();

  expect(state.showConfirm).toHaveBeenCalledTimes(asked);
  expect(open).toHaveBeenCalledTimes(opened);
  if (opened) expect(open.mock.calls[0]![0]).toBe(ADDRESS);
  act(() => root.unmount());
});
