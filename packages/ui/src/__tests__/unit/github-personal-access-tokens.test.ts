// @vitest-environment happy-dom
// TEST_OVERVIEW: an install can turn GitHub personal access tokens off. A token Connection made before keeps working, so its row stays, but it says why the token can no longer be replaced and offers no credential update; a token on an install that allows them keeps its update.
import type { ConnectionView } from "api-server-api";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../modules/connections/api/queries.js", () => ({
  useConnectionTemplates: () => ({ data: [] }),
}));
vi.mock("../../modules/features/api/queries.js", () => ({
  useFeatures: () => ({ data: {} }),
}));
vi.mock(
  "../../modules/connections/hooks/use-reauthenticate-connection.js",
  () => ({
    useReauthenticateConnection: () => ({
      reauthenticate: async () => {},
      busyId: null,
    }),
  }),
);
vi.mock("../../modules/connections/api/mutations.js", () => ({
  useRotateDamConnection: () => ({ isPending: false, mutate: () => {} }),
}));

const { useConnectionMaintenance } =
  await import("../../modules/connections/hooks/use-connection-maintenance.js");
const { DisabledTemplateNote } =
  await import("../../modules/connections/components/disabled-template-note.js");

const REASON =
  "Personal access tokens are turned off on this install. Connect GitHub through the GitHub sign-in or a GitHub App instead.";

const TOKEN = {
  id: "conn-pat",
  name: "my token",
  templateId: "github-pat",
  authKind: "header",
  status: "active",
  hosts: ["api.github.com"],
} as unknown as ConnectionView;

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
});

describe("a GitHub token on an install that turned tokens off", () => {
  // TEST_SCENARIO: the server refuses a new token value once tokens are off, so the row must not offer an update that can only fail; a token on an install that allows them keeps its update.
  it("offers no credential update", () => {
    let actions: ReturnType<
      ReturnType<typeof useConnectionMaintenance>["rowActions"]
    >[] = [];
    function Probe() {
      const { rowActions } = useConnectionMaintenance();
      actions = [
        rowActions({ ...TOKEN, disabledReason: REASON }),
        rowActions(TOKEN),
      ];
      return null;
    }
    act(() => root.render(createElement(Probe)));
    expect(actions[0]?.onUpdateCredential).toBeUndefined();
    expect(actions[1]?.onUpdateCredential).toBeTypeOf("function");
  });

  // TEST_SCENARIO: the owner must learn why the token cannot be replaced and how to connect instead, in the server's own words; a token that is still allowed shows no note.
  it("says why and how to connect instead", () => {
    act(() =>
      root.render(
        createElement(DisabledTemplateNote, {
          connection: { ...TOKEN, disabledReason: REASON },
        }),
      ),
    );
    expect(
      document.body.querySelector(
        '[data-testid="catalog-connection-disabled-conn-pat"]',
      )?.textContent,
    ).toBe(REASON);

    act(() =>
      root.render(createElement(DisabledTemplateNote, { connection: TOKEN })),
    );
    expect(
      document.body.querySelector(
        '[data-testid^="catalog-connection-disabled-"]',
      ),
    ).toBeNull();
  });
});
