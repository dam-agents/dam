// TEST_OVERVIEW: `dam chat-form check` checks a reply holding an A2UI form against the agent's own chat form settings, which it reads from the server for the agent it names, as the platform tool it replaces did: a passing form exits 0, a failing one names its problems and the next attempt, the third failed attempt sends the agent to plain text, a fourth is refused, and an agent whose forms are off is told to ask in plain text.
import { describe, expect, it, vi } from "vitest";
import type { ChatFormPreferences } from "api-server-api/chat-forms";
import {
  A2UI_PLATFORM_CATALOG_ID,
  DEFAULT_CHAT_FORM_PREFERENCES,
} from "api-server-api/chat-forms";
import type { AgentService } from "../modules/agent/index.js";
import type { AgentView } from "../modules/agent/domain/agent-view.js";
import {
  buildCheckCommand,
  FORMS_OFF,
  PLAIN_TEXT,
} from "../modules/chat-form/commands/check.js";
import {
  EXIT_INVALID_INPUT,
  EXIT_RUNTIME_FAILURE,
} from "../modules/shared/exit-codes.js";
import type { TrpcClient } from "../modules/shared/trpc/trpc-client.js";
import {
  captureCommandOutput,
  commandOutput,
  ok,
  okPreflightDeps,
  runCommand,
} from "./command-harness.js";

captureCommandOutput();

const BUILDER: AgentView = {
  id: "agent-00000000000000b1",
  name: "builder",
  templateId: "claude-code",
  image: "claude-code:latest",
  state: "running",
  channels: [],
};

const form = (components: unknown[]) =>
  `Pick one:\n<a2ui-json>\n${JSON.stringify([
    {
      version: "1.0",
      createSurface: {
        surfaceId: "pick",
        catalogId: A2UI_PLATFORM_CATALOG_ID,
        components,
      },
    },
  ])}\n</a2ui-json>`;

const PASSING = form([{ id: "root", component: "Text", text: "Hi" }]);
const FAILING = form([{ id: "root", component: "Column", children: ["gone"] }]);

function check(
  args: string[],
  reply: string,
  preferences: ChatFormPreferences = DEFAULT_CHAT_FORM_PREFERENCES,
  code?: number,
) {
  const query = vi.fn(async () => preferences);
  const trpc = {
    chatForms: { preferences: { query } },
  } as unknown as TrpcClient;
  const run = runCommand(
    buildCheckCommand({
      ...okPreflightDeps(),
      buildTrpc: () => trpc,
      createAgentService: () =>
        ({
          get: async () => ok(BUILDER),
          list: async () => ok([BUILDER]),
        }) as unknown as AgentService,
      readReply: () => reply,
    }),
    ["builder", ...args],
    code,
  );
  return { run, query };
}

describe("dam chat-form check", () => {
  // TEST_SCENARIO: a form the chat renders passes and exits 0, read against the settings of the agent the command names.
  it("passes a form the chat renders", async () => {
    const { run, query } = check([], PASSING);
    expect(await run).toContain("ok");
    expect(query).toHaveBeenCalledWith({ agentId: BUILDER.id });
  });

  // TEST_SCENARIO: a failing form exits 1 with its problems and the next attempt to check with; the JSON carries the same.
  it("names the problems and the next attempt", async () => {
    const out = await check(
      ["--attempt", "2", "--json"],
      FAILING,
      undefined,
      EXIT_RUNTIME_FAILURE,
    ).run;
    const parsed = JSON.parse(out) as {
      ok: boolean;
      problems: unknown[];
      next: string;
    };
    expect(parsed.ok).toBe(false);
    expect(parsed.problems.length).toBeGreaterThan(0);
    expect(parsed.next).toContain("--attempt 3");
  });

  // TEST_SCENARIO: the third failed attempt sends the agent to plain text, and a fourth is refused before anything is read.
  it("sends the agent to plain text after the third attempt", async () => {
    expect(
      await check(["--attempt", "3"], FAILING, undefined, EXIT_RUNTIME_FAILURE)
        .run,
    ).toContain(PLAIN_TEXT);
    const fourth = check(
      ["--attempt", "4"],
      FAILING,
      undefined,
      EXIT_INVALID_INPUT,
    );
    await fourth.run;
    expect(commandOutput.stderr).toContain(PLAIN_TEXT);
    expect(fourth.query).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: the agent's settings count: a form that asks two questions at once fails for an agent set to one question per form, and an agent whose forms are off is told to ask in plain text.
  it("holds the form to the agent's chat form settings", async () => {
    const twoQuestions = form([
      { id: "root", component: "Column", children: ["a", "b"] },
      { id: "a", component: "TextField", label: "Name", value: "" },
      { id: "b", component: "TextField", label: "Team", value: "" },
    ]);
    expect(await check([], twoQuestions).run).toContain("ok");
    expect(
      await check(
        [],
        twoQuestions,
        { ...DEFAULT_CHAT_FORM_PREFERENCES, pacing: "one-at-a-time" },
        EXIT_RUNTIME_FAILURE,
      ).run,
    ).toContain("USER_PREFERENCE");
    await check(
      [],
      PASSING,
      { ...DEFAULT_CHAT_FORM_PREFERENCES, forms: "off" },
      EXIT_RUNTIME_FAILURE,
    ).run;
    expect(commandOutput.stderr).toContain(FORMS_OFF);
  });
});
