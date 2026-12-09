// TEST_OVERVIEW: `dam agent sleep` and `dam agent wake` resolve the Agent by name or id and call agents.sleep or agents.wake. Success prints one line with what happens next. A wake the server refuses, as it refuses one of a disabled Agent, prints the server's reason and exits non-zero, and changes nothing.
import { describe, expect, it } from "vitest";
import type { Agent, AgentsService } from "api-server-api";
import {
  makeAgent as baseAgent,
  withFakeApiServer,
} from "./fake-api-server.js";
import { runDam } from "./run-dam.js";

const makeAgent = (overrides: Partial<Agent> = {}) =>
  baseAgent({ state: "running", ...overrides });

describe("dam agent sleep / wake (integration)", () => {
  const withFixture = (
    agents: Partial<AgentsService>,
    body: (env: Record<string, string>) => Promise<void>,
  ) => withFakeApiServer({ agents }, ({ env }) => body(env));

  // TEST_SCENARIO: sleep by name resolves the id through the list and asks for sleep on that Agent alone.
  it("sleep by name puts that agent to sleep", async () => {
    const slept: string[] = [];
    const agent = makeAgent({ id: "agent-00000000000000aa", name: "tester" });
    await withFixture(
      {
        list: async () => [agent],
        sleep: async (id) => {
          slept.push(id);
          return { ...agent, state: "hibernated" };
        },
      },
      async (env) => {
        const r = await runDam(["agent", "sleep", "tester"], env);

        expect(r.exitCode, `stderr: ${r.stderr}`).toBe(0);
        expect(slept).toEqual(["agent-00000000000000aa"]);
        expect(r.stdout).toBe(
          '✓ Put agent "tester" to sleep. Its next use wakes it.\n',
        );
      },
    );
  });

  // TEST_SCENARIO: wake by id wakes that Agent and prints the state the server answered.
  it("wake by id wakes that agent", async () => {
    const woken: string[] = [];
    const agent = makeAgent({
      id: "agent-00000000000000bb",
      name: "tester",
      state: "hibernated",
    });
    await withFixture(
      {
        get: async () => agent,
        wake: async (id) => {
          woken.push(id);
          return { ok: true, value: { ...agent, state: "starting" } };
        },
      },
      async (env) => {
        const r = await runDam(
          ["agent", "wake", "agent-00000000000000bb"],
          env,
        );

        expect(r.exitCode, `stderr: ${r.stderr}`).toBe(0);
        expect(woken).toEqual(["agent-00000000000000bb"]);
        expect(r.stdout).toBe('✓ Woke agent "tester". State: starting.\n');
      },
    );
  });

  // TEST_SCENARIO: the server refuses to wake a disabled Agent; the CLI prints its reason, exits non-zero and prints no success line.
  it("prints the refusal when the agent is disabled", async () => {
    const agent = makeAgent({
      id: "agent-00000000000000cc",
      name: "tester",
      state: "hibernated",
      disabled: true,
    });
    await withFixture(
      {
        get: async () => agent,
        wake: async () => ({ ok: false, error: { type: "AgentDisabled" } }),
      },
      async (env) => {
        const r = await runDam(
          ["agent", "wake", "agent-00000000000000cc"],
          env,
        );

        expect(r.exitCode).not.toBe(0);
        expect(r.stderr).toContain("disabled");
        expect(r.stdout).not.toContain("✓");
      },
    );
  });
});
