// TEST_OVERVIEW: an Agent's own policy in its General settings, on an install with Sentry. The owner, who may turn the Agent's Sentry switch, gets the text to edit with its version and who saved it, and the rules split from it listed under it, each saying what it grants or restricts and to which roles; while a newer save is being split it says which version's rules apply. An editor, who may not, sees the text and its rules read-only, and nothing where no policy was saved. An install without Sentry shows no policy.
import { ROLES } from "api-server-api";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { AgentView } from "../../types.js";

vi.stubGlobal("window", new EventTarget());

const HOST = "api.githubcopilot.com";

const world = vi.hoisted(() => ({
  sentry: true,
  policy: {
    agentId: "agent-q",
    text: "Only testers close an issue. Developers may label issues.",
    version: 2,
    updatedAt: "2026-12-08T10:00:00.000Z",
    updatedByEmail: "owner@platform.local" as string | null,
    rulesVersion: 2 as number | null,
    rules: [] as {
      text: string;
      kind: "grant" | "restrict";
      operations: { host: string; tool: string; operation: string | null }[];
      roles: string[];
    }[],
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
vi.mock("../../modules/agent-policy/api/queries.js", () => ({
  useAgentPolicy: () => ({ data: world.policy, isError: false }),
}));
vi.mock("../../modules/agent-policy/api/mutations.js", () => ({
  useSaveAgentPolicy: () => ({ mutate: vi.fn(), isPending: false }),
}));

const { AgentPolicySection } =
  await import("../../modules/agent-policy/components/agent-policy-section.js");

world.policy.rules = [
  {
    text: "Only testers close an issue.",
    kind: "restrict",
    operations: [{ host: HOST, tool: "issue_write", operation: "close" }],
    roles: ["tester"],
  },
  {
    text: "Developers may label issues.",
    kind: "grant",
    operations: [{ host: HOST, tool: "issue_write", operation: "label" }],
    roles: ["developer"],
  },
  {
    text: "This agent is used by testers and developers only.",
    kind: "restrict",
    operations: [],
    roles: ["tester", "developer"],
  },
];

const agentAs = (role: "owner" | "editor"): AgentView =>
  ({
    id: "agent-q",
    access:
      role === "owner"
        ? { role, editors: [], permissions: [...ROLES.owner] }
        : {
            role,
            ownerEmail: "owner@platform.local",
            permissions: [...ROLES.editor],
          },
  }) as unknown as AgentView;

const render = (role: "owner" | "editor") =>
  renderToStaticMarkup(
    createElement(AgentPolicySection, { agent: agentAs(role) }),
  );

describe("an Agent's policy in its General settings", () => {
  // TEST_SCENARIO: the owner sees the saved text in an editable field, named "Agent policy", with its version and who saved it.
  it("lets the owner edit the policy", () => {
    const html = render("owner");
    expect(html).toContain("Agent policy");
    expect(html).toContain('data-testid="agent-policy-text"');
    expect(html).toContain("<textarea");
    expect(html).toContain("Only testers close an issue.");
    expect(html).toMatch(/Version 2, saved .* by owner@platform\.local\./);
    expect(html).not.toContain('data-testid="agent-policy-readonly"');
  });

  // TEST_SCENARIO: the rules split from the text are listed under it, each with its clause and what it grants or restricts, to which roles; a rule of no operation covers every operation of the Agent.
  it("lists the rules split from the text", () => {
    const html = render("owner");
    const rules = html.slice(html.indexOf('data-testid="agent-policy-rules"'));
    expect(rules).toContain("Restricts issue_write.close to the role tester.");
    expect(rules).toContain("Grants issue_write.label to the role developer.");
    expect(rules).toContain(
      "Restricts every operation of this agent to the role tester or developer.",
    );
  });

  // TEST_SCENARIO: an editor sees the text and its rules read-only, with no field to edit and a line that only the owner changes it.
  it("shows an editor the policy read-only", () => {
    const html = render("editor");
    expect(html).toContain('data-testid="agent-policy-readonly"');
    expect(html).not.toContain("<textarea");
    expect(html).toContain("Only the agent&#x27;s owner changes its policy.");
    expect(html).toContain("Grants issue_write.label to the role developer.");
  });

  // TEST_SCENARIO: an editor of an Agent with no saved policy sees nothing; the owner sees the empty field.
  it("shows an editor nothing before the owner saves one", () => {
    const before = world.policy;
    world.policy = {
      ...before,
      text: "",
      version: 0,
      updatedAt: null as unknown as string,
      rulesVersion: null,
      rules: [],
    };
    expect(render("editor")).toBe("");
    expect(render("owner")).toContain('data-testid="agent-policy-text"');
    world.policy = before;
  });

  // TEST_SCENARIO: a newer save is still being split, so the section says the earlier version's rules apply until then.
  it("says which rules apply while a save is being split", () => {
    const before = world.policy;
    world.policy = { ...before, version: 3 };
    expect(render("owner")).toContain(
      "Version 3 is being split into rules; until then the rules of version 2 apply.",
    );
    world.policy = before;
  });

  // TEST_SCENARIO: the install has no Sentry, so nothing would split the policy; the section is left out.
  it("is left out on an install without Sentry", () => {
    world.sentry = false;
    expect(render("owner")).toBe("");
    world.sentry = true;
  });
});
