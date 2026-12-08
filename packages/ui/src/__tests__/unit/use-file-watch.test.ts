// @vitest-environment happy-dom
// TEST_OVERVIEW: useFileWatch subscribes to files.watchFile only when the agent is operable and path is non-empty, ignoring empty paths from relative "./" links, and invalidates only notices matching the watched path.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({
  operable: true,
  invalidateQueries: vi.fn(),
  unsubscribe: vi.fn(),
  subscribe: vi.fn(),
}));

vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: fake.invalidateQueries }),
}));
vi.mock("../../modules/agents/api/queries.js", () => ({
  useIsAgentOperable: () => fake.operable,
}));
vi.mock("../../modules/agents/agent-trpc.js", () => ({
  agentTrpc: () => ({
    files: {
      watchFile: {
        subscribe: fake.subscribe,
      },
    },
  }),
}));

const { useFileWatch } =
  await import("../../modules/files/hooks/use-file-watch.js");
const { fileKeys } = await import("../../modules/files/api/keys.js");

let root: Root;
let container: HTMLDivElement;

function mount(agentId: string | null, path: string | null) {
  function Probe() {
    useFileWatch(agentId, path);
    return null;
  }
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => root.render(createElement(Probe)));
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  fake.operable = true;
  fake.invalidateQueries.mockReset();
  fake.unsubscribe.mockReset();
  fake.subscribe.mockReset();
  fake.subscribe.mockReturnValue({ unsubscribe: fake.unsubscribe });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

// TEST_SCENARIO: path is an empty string (as produced by normalizing a "./" markdown link) or null; useFileWatch must not open a watchFile subscription or start a retry loop.
it("does not subscribe when path is empty or null", () => {
  mount("agent-1", "");
  expect(fake.subscribe).not.toHaveBeenCalled();
  act(() => root.unmount());
  container.remove();

  mount("agent-1", null);
  expect(fake.subscribe).not.toHaveBeenCalled();
});

// TEST_SCENARIO: a non-empty path with an operable agent subscribes to watchFile and invalidates file content only for notices matching the watched path.
it("subscribes for a non-empty path and invalidates only matching notices", () => {
  let onData: ((notice: unknown) => void) | undefined;
  fake.subscribe.mockImplementation(
    (_input: { path: string }, handlers: { onData: (n: unknown) => void }) => {
      onData = handlers.onData;
      return { unsubscribe: fake.unsubscribe };
    },
  );

  mount("agent-1", "docs/readme.md");
  expect(fake.subscribe).toHaveBeenCalledWith(
    { path: "docs/readme.md" },
    expect.objectContaining({ onData: expect.any(Function) }),
  );

  onData?.({ topic: "file", path: "other.md" });
  expect(fake.invalidateQueries).not.toHaveBeenCalled();

  onData?.({ topic: "file", path: "docs/readme.md" });
  expect(fake.invalidateQueries).toHaveBeenCalledExactlyOnceWith({
    queryKey: fileKeys.content("agent-1", "docs/readme.md"),
  });
});
