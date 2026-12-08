// TEST_OVERVIEW: An agent's People page says who can do what with it, as one ladder from most to least: its owner, its Agent Editors, the agent itself, and anyone who can put text in front of it. The owner's view names the connections a chat or a schedule works with and warns when the agent acts as the owner on the platform, also while that is not known yet; an editor's view names neither and says it in general. The owner edits the Editor List in its row; an editor can only leave.
import type { AgentAccess } from "api-server-api";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { DamHold } from "../../modules/connections/lib/dam-connection.js";
import type { AgentView } from "../../types.js";

const hooks = vi.hoisted(() => ({
  dam: "not-held" as DamHold,
  acting: null as string[] | null,
  email: "ada@example.com",
}));

vi.mock("../../auth.js", () => ({
  getUser: () => ({ profile: { email: hooks.email } }),
}));
vi.mock("../../brand.js", () => ({ getBrand: () => ({ name: "Acme" }) }));
vi.mock("../../modules/agents/hooks/use-holds-dam-connection.js", () => ({
  useHoldsDamConnection: () => hooks.dam,
}));
vi.mock("../../modules/agents/hooks/use-acting-connection-names.js", () => ({
  useActingConnectionNames: () => hooks.acting,
}));
vi.mock("../../modules/agents/api/mutations.js", () => ({
  useSetAgentEditors: () => ({ isPending: false, mutate: () => {} }),
}));
vi.mock("../../modules/sandboxes/hooks/use-agent-management.js", () => ({
  useAgentManagement: () => ({ leaving: false, leave: async () => {} }),
}));

const { peopleLadder } =
  await import("../../modules/agents/lib/people-ladder.js");
const { TooltipProvider } = await import("../../components/ui/tooltip.js");
const { PeopleSection } =
  await import("../../modules/sandboxes/components/people-section.js");

const owner = (dam: DamHold, acting: readonly string[] = []) =>
  peopleLadder({ viewer: "owner", dam, actingConnections: acting }, "Acme");
const editor = () => peopleLadder({ viewer: "editor" }, "Acme");
const rowOf = (
  rows: ReturnType<typeof owner>,
  key: "you" | "editors" | "agent" | "text",
) => rows.find((row) => row.key === key)!;

const page = (access: AgentAccess) =>
  renderToStaticMarkup(
    createElement(
      TooltipProvider,
      null,
      createElement(PeopleSection, {
        agent: { id: "a-1", name: "builder", access } as AgentView,
      }),
    ),
  );

beforeEach(() => {
  hooks.dam = "not-held";
  hooks.acting = null;
  hooks.email = "ada@example.com";
});

describe("the ladder's rows", () => {
  // TEST_SCENARIO: both views list the same four rows, most to least; the owner reads their own row as "You", an editor reads it as "Owner".
  it("orders the rows from most to least", () => {
    expect(owner("not-held").map((row) => [row.key, row.label])).toEqual([
      ["you", "You"],
      ["editors", "Editors"],
      ["agent", "The agent itself"],
      ["text", "Anyone who can put text in front of it"],
    ]);
    expect(editor().map((row) => row.label)[0]).toBe("Owner");
  });

  // TEST_SCENARIO: the Editors row says what an editor holds since an editor works with the agent as its owner does: chat in every session, the owner's included, its files, starting and stopping it, its schedules, skills, artifacts and Environments; and that what it holds and who reaches it stay the owner's.
  it("says what an editor can and cannot do", () => {
    const { text } = rowOf(owner("not-held"), "editors");
    expect(text).toMatch(/^Chat with it in every session, yours included/);
    expect(text).toMatch(/Read and change its files, start and stop it/);
    expect(text).toMatch(
      /manage its schedules, skills, artifacts and Environments/,
    );
    expect(text).toMatch(
      /change none of what it holds or who reaches it: its settings, connections, network and editors/,
    );
    expect(text).toMatch(/on your spend limits and with its connections\.$/);
    expect(rowOf(editor(), "editors").text).toMatch(
      /^Chat with it in every session, the owner's included/,
    );
  });

  // TEST_SCENARIO: the last row names who steers an agent without any role: people in a channel it answers and the authors of what it reads.
  it("names who steers the agent through text", () => {
    expect(rowOf(owner("not-held"), "text").text).toMatch(
      /People in a channel it answers, and whoever wrote what it reads/,
    );
  });
});

describe("the connections the Editors row names", () => {
  // TEST_SCENARIO: the owner reads which connections a chat or a schedule works with, each as its account where known.
  it("names each connection", () => {
    const row = rowOf(
      owner("not-held", ["GitHub as tomkis", "Google Drive", "Linear"]),
      "editors",
    );
    expect(row.text).toMatch(
      /with its connections: GitHub as tomkis, Google Drive, Linear\.$/,
    );
    expect(row.connections?.more).toBe(0);
  });

  // TEST_SCENARIO: more than three connections show three and count the rest; the tooltip lists them all.
  it("shows more than three in a tooltip", () => {
    const names = ["GitHub as tomkis", "Slack", "Linear", "Notion", "Jira"];
    const row = rowOf(owner("not-held", names), "editors");
    expect(row.text).toMatch(/GitHub as tomkis, Slack, Linear and 2 more\.$/);
    expect(row.connections).toMatchObject({ names, more: 2 });
  });

  // TEST_SCENARIO: an editor may not read the Agent's connections, so their view names none and speaks of the owner's spend limits.
  it("names none to an editor", () => {
    const row = rowOf(editor(), "editors");
    expect(row.connections).toBeNull();
    expect(row.text).toMatch(
      /on its owner's spend limits and with its connections\.$/,
    );
  });
});

describe("the agent itself", () => {
  // TEST_SCENARIO: an agent that holds the platform connection as its owner, or one not known yet, is a warning that everyone on the page can act as the owner on the platform.
  it.each<DamHold>(["held", "unknown"])("warns when the hold is %s", (dam) => {
    const row = rowOf(owner(dam), "agent");
    expect(row.tone).toBe("warning");
    expect(row.text).toMatch(
      /holds the Acme connection as you, so it, and everyone on this page, can act as you on Acme/,
    );
  });

  // TEST_SCENARIO: an agent that does not act as its owner is told plainly, with the most its own key allows.
  it("says what an agent acting as itself can do", () => {
    const row = rowOf(owner("not-held"), "agent");
    expect(row.tone).toBe("neutral");
    expect(row.text).toMatch(
      /never acts as you on Acme: it works only on itself and its sub-agents, such as its schedules, skills, artifacts and Environments/,
    );
  });

  // TEST_SCENARIO: an editor cannot read how the agent reaches the platform, so their view says it in general and never warns.
  it("says it in general to an editor", () => {
    const row = rowOf(editor(), "agent");
    expect(row.tone).toBe("neutral");
    expect(row.text).toBe(
      "Uses its connections, and does on Acme what its owner lets it.",
    );
  });
});

describe("the People page", () => {
  // TEST_SCENARIO: the owner reads the ladder with the Editor List in the Editors row, and the warning row is set apart as a warning.
  it("shows the owner the ladder with the Editor List", () => {
    hooks.dam = "held";
    const html = page({
      role: "owner",
      editors: ["bea@example.com"],
      permissions: [],
    } as AgentAccess);
    expect(html).toContain("Who can do what with this agent");
    expect(html).toContain("you (ada@example.com)");
    expect(html).toContain("bea@example.com");
    expect(html).toContain('data-testid="people-row-editors"');
    expect(html).toMatch(/role="note"[^>]*>[^<]*holds the Acme connection/);
    expect(html).not.toContain("Leave");
  });

  // TEST_SCENARIO: an editor reads the same ladder, the owner's email, the other editors, and a Leave button on their own row alone.
  it("shows an editor the ladder and Leave on their own row", () => {
    hooks.email = "bea@example.com";
    const html = page({
      role: "editor",
      ownerEmail: "ada@example.com",
      editors: ["bea@example.com", "cy@example.com"],
      permissions: [],
    } as AgentAccess);
    expect(html).toContain("Only the owner adds and removes editors.");
    expect(html).toContain("ada@example.com");
    expect(html).toContain("you (bea@example.com)");
    expect(html.match(/>Leave</g)).toHaveLength(1);
    expect(html).not.toContain('role="note"');
  });
});
