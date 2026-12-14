// TEST_OVERVIEW: The sidebar's Home, Artifacts and Starter kits entries behave alike: each opens its own page and shows as current while that page is shown, rather than one opening a page, one a side panel and one a dialog. Help, at the foot, gathers the install's outside help pages, the documentation and the community channel, in one menu.
import { beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  view: "home",
  setView: vi.fn(),
  navigateToSettings: vi.fn(),
}));

vi.mock(
  "../../modules/links/api/queries.js",
  () => import("./support/fake-links.js"),
);
vi.mock("../../store.js", () => ({
  useStore: (select: (s: typeof state) => unknown) => select(state),
}));

const { CHART_DEFAULT_LINKS, fakeLinks } =
  await import("./support/fake-links.js");
const { useSidebarDestinations } =
  await import("../../modules/platform/hooks/use-sidebar-destinations.js");

it("TEST_SCENARIO: Home, Artifacts and Starter kits each open their own page", () => {
  const [home, artifacts, kits] = useSidebarDestinations().primary;
  home!.navigate();
  artifacts!.navigate();
  kits!.navigate();
  expect(state.setView.mock.calls).toEqual([
    ["home"],
    ["artifacts"],
    ["starter-kits"],
  ]);
});

beforeEach(() => {
  state.view = "home";
  fakeLinks.current = { ...CHART_DEFAULT_LINKS };
  vi.clearAllMocks();
});

// TEST_SCENARIO: Help offers the documentation and the community channel side by side, each opening the install's own page.
it("offers Documentation and Ask the community under Help", () => {
  fakeLinks.current = {
    ...CHART_DEFAULT_LINKS,
    community: "https://chat.example.com/community",
  };
  const [help, settings] = useSidebarDestinations().secondary;
  expect(help?.label).toBe("Help");
  expect(help?.links?.map(({ label, href }) => ({ label, href }))).toEqual([
    { label: "Documentation", href: "https://dam-agents.github.io/docs/" },
    { label: "Ask the community", href: "https://chat.example.com/community" },
  ]);
  expect(settings?.label).toBe("Settings");
});

// TEST_SCENARIO: an install that sets only one of the two links keeps Help with that one, rather than an entry that opens nothing.
it("keeps Help with only the link the install sets", () => {
  fakeLinks.current = { ...CHART_DEFAULT_LINKS, community: null };
  expect(
    useSidebarDestinations().secondary[0]?.links?.map(({ label, href }) => ({
      label,
      href,
    })),
  ).toEqual([
    { label: "Documentation", href: "https://dam-agents.github.io/docs/" },
  ]);
  fakeLinks.current = {
    ...CHART_DEFAULT_LINKS,
    docs: null,
    community: "https://chat.example.com/community",
  };
  expect(
    useSidebarDestinations().secondary[0]?.links?.map(({ label, href }) => ({
      label,
      href,
    })),
  ).toEqual([
    { label: "Ask the community", href: "https://chat.example.com/community" },
  ]);
});

// TEST_SCENARIO: an install that sets neither a documentation site nor a community channel has no Help entry, rather than one that opens an empty menu.
it("leaves Help out when the install sets neither link", () => {
  fakeLinks.current = { ...CHART_DEFAULT_LINKS, docs: null, community: null };
  expect(useSidebarDestinations().secondary.map((d) => d.label)).toEqual([
    "Settings",
  ]);
});

it.each([
  ["home", "Home"],
  ["artifacts", "Artifacts"],
  ["starter-kits", "Starter kits"],
  ["starter-kit", "Starter kits"],
])("TEST_SCENARIO: on the %s page, only %s is current", (view, label) => {
  state.view = view;
  expect(
    useSidebarDestinations()
      .primary.filter((d) => d.active)
      .map((d) => d.label),
  ).toEqual([label]);
});
