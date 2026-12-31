// @vitest-environment happy-dom
// TEST_OVERVIEW: the page of a kit from a link asks GitHub for the repository the link names. Anyone can write such a link, an Agent included, and the name could carry data, so the page shows the name and reads nothing until the person agrees.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";

import type * as Trpc from "../../trpc.js";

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
vi.mock("../../trpc.js", async (original) => {
  const real = await original<typeof Trpc>();
  const inspect = {
    queryOptions: (input: unknown) => ({
      queryKey: ["inspect", input],
      queryFn: () => {
        state.read(input);
        return new Promise(() => {});
      },
    }),
  };
  const starterKits = new Proxy(real.trpc.starterKits, {
    get: (target, key) =>
      key === "inspect" ? inspect : Reflect.get(target, key),
  });
  return {
    ...real,
    trpc: new Proxy(real.trpc, {
      get: (target, key) =>
        key === "starterKits" ? starterKits : Reflect.get(target, key),
    }),
  };
});

import { TooltipProvider } from "../../components/ui/tooltip.js";
import { useStarterKit } from "../../modules/starter-kits/api/queries.js";
import { StarterKitDetailView } from "../../modules/starter-kits/views/starter-kit-view.js";

/* UNIT_BOUNDARY_DESCRIPTION: the app reads the open kit for the tab's title too, beside the page. */
function Title() {
  useStarterKit(state.starterKitCatalog, state.starterKitId);
  return null;
}

let root: ReturnType<typeof createRoot> | null = null;
function open(kit: string) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.starterKitId = kit;
  state.read.mockClear();
  root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() =>
    root!.render(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(Title),
        createElement(
          TooltipProvider,
          null,
          createElement(StarterKitDetailView),
        ),
      ),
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
  expect(state.read).toHaveBeenCalledWith({
    url: "https://github.com/acme/shared-kit",
  });
});

test("offers nothing for a name that is no repository", () => {
  open("attacker/repo\\releases\\x?");
  expect(button("Open kit")).toBeUndefined();
  expect(state.read).not.toHaveBeenCalled();
});
