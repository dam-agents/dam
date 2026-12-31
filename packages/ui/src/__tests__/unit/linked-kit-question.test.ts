// @vitest-environment happy-dom
// TEST_OVERVIEW: the page of a kit from a link asks GitHub for the repository the link names. Anyone can write such a link, an Agent included, and the name could carry data, so the page shows the name and reads nothing until the person agrees.
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";

const state = vi.hoisted(() => ({
  starterKitCatalog: "link",
  starterKitId: "acme/shared-kit",
  setView: vi.fn(),
  setKitBrowserOpen: vi.fn(),
  read: vi.fn(),
}));
vi.mock("../../store.js", () => ({
  useStore: (select: (value: typeof state) => unknown) => select(state),
}));
vi.mock("../../modules/starter-kits/api/queries.js", () => ({
  useStarterKit: (catalog: string, id: string) => {
    state.read(catalog, id);
    return { data: undefined, isPending: true, isError: false, error: null };
  },
}));

import { TooltipProvider } from "../../components/ui/tooltip.js";
import { StarterKitDetailView } from "../../modules/starter-kits/views/starter-kit-view.js";

let root: ReturnType<typeof createRoot> | null = null;
function open(kit: string) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.starterKitId = kit;
  state.read.mockClear();
  root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() =>
    root!.render(
      createElement(TooltipProvider, null, createElement(StarterKitDetailView)),
    ),
  );
}
const button = (label: string) =>
  [...document.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === label,
  );
afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = "";
});

test("reads the repository only after the person agrees", () => {
  open("acme/shared-kit");
  expect(document.body.textContent).toContain(
    "https://github.com/acme/shared-kit",
  );
  expect(state.read).not.toHaveBeenCalled();
  act(() => button("Open kit")!.click());
  expect(state.read).toHaveBeenCalledWith("link", "acme/shared-kit");
});

test("offers nothing for a name that is no repository", () => {
  open("attacker/repo\\releases\\x?");
  expect(button("Open kit")).toBeUndefined();
  expect(state.read).not.toHaveBeenCalled();
});
