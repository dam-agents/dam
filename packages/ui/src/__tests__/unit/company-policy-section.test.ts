// TEST_OVERVIEW: the Operator page's company security policy card shows only on an install with Sentry, names it, shows the saved text with its version and who saved it, and lists the rules split from the text under it: each sentence, what it covers and the roles it needs, and which version's rules apply while a newer save is being split.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.stubGlobal("window", new EventTarget());

const world = vi.hoisted(() => ({
  sentry: true,
  policy: {
    text: "Developers and testers may comment on issues. Only testers may close issues.",
    version: 2,
    updatedAt: "2026-12-06T10:00:00.000Z",
    updatedByEmail: "dev@platform.local" as string | null,
    rulesVersion: 2 as number | null,
    rules: [
      {
        text: "Only testers may close issues.",
        operations: [
          {
            host: "api.githubcopilot.com",
            tool: "issue_write",
            operation: "close" as string | null,
          },
        ],
        agents: [] as { id: string; name: string | null }[],
        roles: ["tester"],
      },
      {
        text: "The QA sign-off agent is used by testers only.",
        operations: [],
        agents: [{ id: "agent-q", name: "qa-signoff" as string | null }],
        roles: ["tester"],
      },
      {
        text: "Developers and testers may comment on issues.",
        operations: [
          {
            host: "api.githubcopilot.com",
            tool: "add_issue_comment",
            operation: null as string | null,
          },
        ],
        agents: [],
        roles: ["developer", "tester"],
      },
    ],
  },
}));

vi.mock("../../modules/features/api/queries.js", () => ({
  useInstallCapabilities: () => ({
    data: {
      features: {},
      telemetryBackend: false,
      ...(world.sentry ? { sentry: { name: "Sentry" } } : {}),
    },
  }),
}));
vi.mock("../../modules/company-policy/api/queries.js", () => ({
  useCompanyPolicy: () => ({ data: world.policy, isError: false }),
}));
vi.mock("../../modules/company-policy/api/mutations.js", () => ({
  useSaveCompanyPolicy: () => ({ mutate: vi.fn(), isPending: false }),
}));

const { CompanyPolicySection, savedLine } =
  await import("../../modules/company-policy/components/company-policy-section.js");

const render = () => renderToStaticMarkup(createElement(CompanyPolicySection));

describe("the company security policy card", () => {
  // TEST_SCENARIO: an install with Sentry; the card names it and shows the saved text with its version and who saved it.
  it("shows the policy in force", () => {
    world.sentry = true;
    const html = render();
    expect(html).toContain("Company security policy");
    expect(html).toContain("Decided by Sentry");
    expect(html).toContain("Only testers may close issues.");
    expect(html).toMatch(/Version 2, saved .* by dev@platform\.local\./);
  });

  // TEST_SCENARIO: the rules split from the text are listed under it, each with what it covers (an operation, a whole tool, an Agent by name) and the roles any one of which it needs.
  it("lists the rules split from the text", () => {
    world.sentry = true;
    const html = render();
    const rules = html.slice(
      html.indexOf('data-testid="company-policy-rules"'),
    );
    expect(rules).toContain("Rules about who may do what");
    expect(rules).toContain("Only testers may close issues.");
    expect(rules).toContain(
      "Covers issue_write.close, on every agent. Needs the role tester.",
    );
    expect(rules).toContain(
      "Covers every operation, on qa-signoff. Needs the role tester.",
    );
    expect(rules).toContain(
      "Covers add_issue_comment, on every agent. Needs the role developer or tester.",
    );
  });

  // TEST_SCENARIO: a newer save is still being split, so the card says the earlier version's rules apply until then.
  it("says which rules apply while a save is being split", () => {
    world.sentry = true;
    world.policy = { ...world.policy, version: 3 };
    expect(render()).toContain(
      "Version 3 is being split into rules; until then the rules of version 2 apply.",
    );
    world.policy = { ...world.policy, version: 2 };
  });

  // TEST_SCENARIO: the install has no Sentry, so nothing would split the policy; the card is left out.
  it("is left out on an install without Sentry", () => {
    world.sentry = false;
    expect(render()).toBe("");
    world.sentry = true;
  });

  // TEST_SCENARIO: before the first save the policy is empty at version 0, so there is no saved line; a save with no email names only the version and time.
  it("says nothing was saved before the first save", () => {
    expect(
      savedLine({ version: 0, updatedAt: null, updatedByEmail: null }),
    ).toBeNull();
    expect(
      savedLine({
        version: 1,
        updatedAt: "2026-11-26T10:00:00.000Z",
        updatedByEmail: null,
      }),
    ).toMatch(/^Version 1, saved .*\.$/);
  });
});
