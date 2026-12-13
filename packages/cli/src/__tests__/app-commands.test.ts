// TEST_OVERVIEW: `dam app` runs an agent's Apps. Inside an agent's sandbox the Apps are that agent's, from PLATFORM_AGENT_ID; elsewhere `--agent` names the agent. Creating one sends what was typed, parsed, and prints its addresses and the ssh shortcut to enter it. The other commands find the App by its name among the agent's own Apps, and an App that is not there ends with its own exit code before any change is asked for. The list shows the agent's Apps and those shared with it, never who may open them.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentService } from "../modules/agent/index.js";
import type { AgentView } from "../modules/agent/domain/agent-view.js";
import { buildCreateCommand } from "../modules/app/commands/create.js";
import { buildDeleteCommand } from "../modules/app/commands/delete.js";
import { buildListCommand } from "../modules/app/commands/list.js";
import { buildUpdateCommand } from "../modules/app/commands/update.js";
import { buildWakeCommand } from "../modules/app/commands/wake.js";
import {
  EXIT_APP_NOT_FOUND,
  EXIT_INVALID_INPUT,
} from "../modules/shared/exit-codes.js";
import {
  captureCommandOutput,
  commandOutput,
  ok,
  okPreflightDeps,
  runCommand,
} from "./command-harness.js";

captureCommandOutput();

const BUILDER = "agent-00000000000000b1";
const PREVIEW = "agent-00000000000000e1";

const agents = {
  list: async () =>
    ok([
      { id: BUILDER, name: "builder", channels: [] },
    ] as unknown as AgentView[]),
} as unknown as AgentService;

const app = (over: Record<string, unknown> = {}) => ({
  id: PREVIEW,
  name: "pr-42",
  state: "running",
  expiresAt: "2026-12-18T10:00:00.000Z",
  idleTimeoutMin: 240,
  peopleWhoMayOpen: 2,
  endpoints: [
    { name: "app", port: 3000, url: "https://app-pr-42.example.test" },
  ],
  ...over,
});

function server() {
  const calls = {
    ofAgent: vi.fn(async (_: { owningAgentId: string }) => [app()]),
    sharedWith: vi.fn(async (_: { agentId: string }) => [
      {
        id: "agent-00000000000000f1",
        name: "docs",
        sharedWithYou: true,
        owningAgentName: "writer",
        ownerName: "Ben",
        state: "sleeping",
        expiresAt: "never",
        endpoints: [
          { name: "web", port: 8080, url: "https://web-docs.example.test" },
        ],
      },
    ]),
    create: vi.fn(async (input: Record<string, unknown>) =>
      app({ name: input.name }),
    ),
    update: vi.fn(async (_: Record<string, unknown>) =>
      app({ expiresAt: "never", idleTimeoutMin: "never" }),
    ),
    wake: vi.fn(async (_: { id: string }) => undefined),
    delete: vi.fn(async (_: { id: string }) => undefined),
  };
  return {
    calls,
    deps: {
      ...okPreflightDeps(),
      createAgentService: () => agents,
      buildTrpc: () =>
        ({
          apps: {
            ofAgent: { query: calls.ofAgent },
            sharedWith: { query: calls.sharedWith },
            create: { mutate: calls.create },
            update: { mutate: calls.update },
            wake: { mutate: calls.wake },
            delete: { mutate: calls.delete },
          },
        }) as never,
    },
  };
}

beforeEach(() => vi.stubEnv("PLATFORM_AGENT_ID", BUILDER));
afterEach(() => vi.unstubAllEnvs());

describe("dam app create", () => {
  // TEST_SCENARIO: inside the agent's sandbox, the App is the agent's own; the endpoints, expiry and idle timeout go parsed, and the output names its address and how to enter it
  it("creates the App for the agent it runs in and prints how to enter it", async () => {
    const s = server();
    const out = await runCommand(buildCreateCommand(s.deps), [
      "pr-42",
      "--endpoint",
      "app:3000:/healthz",
      "--endpoint",
      "api:8080",
      "--start",
      "docker compose up -d",
      "--expires",
      "never",
      "--idle-timeout",
      "4h",
    ]);
    expect(s.calls.create).toHaveBeenCalledWith({
      owningAgentId: BUILDER,
      name: "pr-42",
      endpoints: [
        { name: "app", port: 3000, ready: "/healthz" },
        { name: "api", port: 8080 },
      ],
      start: "docker compose up -d",
      expiresAt: "never",
      idleTimeoutMin: 240,
    });
    expect(out).toContain(`✓ Created App pr-42 (${PREVIEW})`);
    expect(out).toContain("app: https://app-pr-42.example.test");
    expect(out).toContain("Enter it: ssh app-pr-42");
  });

  // TEST_SCENARIO: an endpoint the server would refuse ends the command before any call
  it("refuses a wrong endpoint before any call", async () => {
    const s = server();
    await runCommand(
      buildCreateCommand(s.deps),
      ["pr-42", "--endpoint", "app"],
      EXIT_INVALID_INPUT,
    );
    expect(commandOutput.stderr).toContain("--endpoint: app is not name:port");
    expect(s.calls.create).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: outside an agent's sandbox, with no --agent, the command asks for the agent and calls nothing
  it("asks for the agent outside a sandbox", async () => {
    vi.stubEnv("PLATFORM_AGENT_ID", "");
    const s = server();
    await runCommand(
      buildCreateCommand(s.deps),
      ["pr-42", "--endpoint", "app:3000"],
      EXIT_INVALID_INPUT,
    );
    expect(commandOutput.stderr).toContain("--agent <agent>");
    expect(s.calls.create).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: --agent names the agent by name, and the call carries its id
  it("resolves --agent by name", async () => {
    vi.stubEnv("PLATFORM_AGENT_ID", "");
    const s = server();
    await runCommand(buildCreateCommand(s.deps), [
      "pr-42",
      "--endpoint",
      "app:3000",
      "--agent",
      "builder",
    ]);
    expect(s.calls.create.mock.calls[0]?.[0]).toMatchObject({
      owningAgentId: BUILDER,
    });
  });
});

describe("dam app list", () => {
  // TEST_SCENARIO: the table lists the agent's own Apps with how many people may open them, then those shared with it by the agent that owns them
  it("lists the agent's Apps and those shared with it", async () => {
    const s = server();
    const out = await runCommand(buildListCommand(s.deps), []);
    expect(s.calls.ofAgent).toHaveBeenCalledWith({ owningAgentId: BUILDER });
    expect(s.calls.sharedWith).toHaveBeenCalledWith({ agentId: BUILDER });
    expect(out).toMatch(
      /pr-42\s+running\s+Preview until 2026-12-18T10:00:00.000Z\s+2\s+/,
    );
    expect(out).toMatch(/docs\s+sleeping\s+Published\s+shared by writer/);
  });

  // TEST_SCENARIO: --json emits both lists as the server wrote them
  it("emits both lists as JSON", async () => {
    const s = server();
    const out = await runCommand(buildListCommand(s.deps), ["--json"]);
    const parsed = JSON.parse(out) as { apps: unknown[]; shared: unknown[] };
    expect(parsed.apps).toHaveLength(1);
    expect(parsed.shared).toHaveLength(1);
  });
});

describe("dam app update, wake and delete", () => {
  // TEST_SCENARIO: an update finds the App by its name and sends only what was typed, with a removed ready path as null
  it("sends only what was typed, for the App of that name", async () => {
    const s = server();
    const out = await runCommand(buildUpdateCommand(s.deps), [
      "pr-42",
      "--expires",
      "never",
      "--idle-timeout",
      "never",
      "--ready",
      "app=",
    ]);
    expect(s.calls.update).toHaveBeenCalledWith({
      id: PREVIEW,
      expiresAt: "never",
      idleTimeoutMin: "never",
      ready: { app: null },
    });
    expect(out).toContain("published, kept until deleted, kept awake");
  });

  // TEST_SCENARIO: an update with nothing to change is refused before any call
  it("refuses an update with nothing to change", async () => {
    const s = server();
    await runCommand(buildUpdateCommand(s.deps), ["pr-42"], EXIT_INVALID_INPUT);
    expect(s.calls.ofAgent).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: wake and delete act on the App of that name; delete with --yes asks nothing
  it("wakes and deletes the App of that name", async () => {
    const s = server();
    expect(await runCommand(buildWakeCommand(s.deps), ["pr-42"])).toContain(
      "Waking App pr-42",
    );
    expect(s.calls.wake).toHaveBeenCalledWith({ id: PREVIEW });
    expect(
      await runCommand(buildDeleteCommand(s.deps), ["pr-42", "--yes"]),
    ).toContain("Deleted App pr-42");
    expect(s.calls.delete).toHaveBeenCalledWith({ id: PREVIEW });
  });

  // TEST_SCENARIO: an App the agent does not own under that name ends with its own exit code, and nothing is changed
  it("ends with the App-not-found exit code for an unknown name", async () => {
    const s = server();
    await runCommand(
      buildDeleteCommand(s.deps),
      ["nope", "--yes"],
      EXIT_APP_NOT_FOUND,
    );
    expect(commandOutput.stderr).toContain("no App named nope");
    expect(s.calls.delete).not.toHaveBeenCalled();
  });
});
