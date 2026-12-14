// TEST_OVERVIEW: the Agent's Sentry switch in its General settings. It shows only on an install that has Sentry, under the name the install gives it, and says what it does: put the agent's tool calls under the company security policy and the agent's own policy, whose rules the person sees read-only beside their own. Its text never names how the rules are decided. A person who may not change the agent's Connections sees it switched off from their hands.
import { type Permission, ROLES } from "api-server-api";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { AgentView } from "../../types.js";

const world = vi.hoisted(() => ({
  sentry: undefined as undefined | { name: string; description?: string },
}));

vi.mock("../../modules/features/api/queries.js", () => ({
  useInstallCapabilities: () => ({
    data: { features: {}, telemetryBackend: false, sentry: world.sentry },
  }),
}));
vi.mock("../../modules/sentry/api/mutations.js", () => ({
  useSetSentry: () => ({ mutate: vi.fn(), isPending: false }),
}));

const { SentryCard } =
  await import("../../modules/sentry/components/sentry-card.js");

function render(
  sentry: typeof world.sentry,
  permissions: readonly Permission[] = ROLES.owner,
): string {
  world.sentry = sentry;
  const agent = {
    id: "agent-1",
    sentry: true,
    access: { role: "owner", editors: [], permissions: [...permissions] },
  } as unknown as AgentView;
  return renderToStaticMarkup(createElement(SentryCard, { agent }));
}

describe("the Sentry card", () => {
  // TEST_SCENARIO: an install without Sentry shows no switch at all.
  it("is absent on an install without Sentry", () => {
    expect(render(undefined)).toBe("");
  });

  // TEST_SCENARIO: an install that names it "Sentry" shows the switch under that name, on, with the generic text about the company security policy, and no word of the mechanism.
  it("shows the install's name and what it does", () => {
    const html = render({ name: "Sentry" });
    expect(html).toContain("Sentry");
    expect(html).toContain("under the company security");
    expect(html).toContain("read-only");
    expect(html).toMatch(/aria-checked="true"/);
    expect(html).not.toMatch(/disabled=""/);
    expect(html).not.toMatch(/OPA|Rego|sidecar|aiac/);
  });

  // TEST_SCENARIO: the install's own description replaces the generic one.
  it("takes the install's description", () => {
    expect(
      render({
        name: "Sentry",
        description: "Rules from what the agent is for.",
      }),
    ).toContain("Rules from what the agent is for.");
  });

  // TEST_SCENARIO: a person who may not change the agent's Connections sees the switch disabled.
  it("is disabled for a person who may not change the Connections", () => {
    expect(
      render(
        { name: "Sentry" },
        ROLES.owner.filter((p) => p !== "credentials:manage"),
      ),
    ).toMatch(/disabled=""/);
  });
});
