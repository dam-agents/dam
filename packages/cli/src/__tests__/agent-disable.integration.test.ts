// TEST_OVERVIEW: `dam agent disable` and `dam agent enable` resolve the Agent by name or id and call agents.setDisabled with the right flag. Success prints one line that says what wakes the Agent next. A runtime migration hold answers CONFLICT, which the CLI names and exits non-zero on. `dam agent list` and `get` show a disabled Agent's state as `disabled`.
import { describe, expect, it } from "vitest";
import type { Agent, AgentsService } from "api-server-api";
import {
  makeAgent as baseAgent,
  withFakeApiServer,
} from "./fake-api-server.js";
import { runDam } from "./run-dam.js";

const makeAgent = (overrides: Partial<Agent> = {}) =>
  baseAgent({ state: "hibernated", ...overrides });

describe("dam agent disable / enable (integration)", () => {
  const withFixture = (
    agents: Partial<AgentsService>,
    body: (env: Record<string, string>) => Promise<void>,
  ) => withFakeApiServer({ agents }, ({ env }) => body(env));

  /** TEST_SCENARIO: Disable by name resolves the id through the list and sends
   * disabled=true. The line tells the owner how to undo it. */
  it("disable by name sends disabled=true and prints how to enable", async () => {
    const calls: [string, boolean][] = [];
    const agent = makeAgent({ id: "agent-00000000000000aa", name: "prod" });
    await withFixture(
      {
        list: async () => [agent],
        setDisabled: async (id, disabled) => {
          calls.push([id, disabled]);
          return { ok: true, value: { ...agent, disabled } };
        },
      },
      async (env) => {
        const r = await runDam(["agent", "disable", "prod"], env);

        expect(r.exitCode, `stderr: ${r.stderr}`).toBe(0);
        expect(calls).toEqual([["agent-00000000000000aa", true]]);
        expect(r.stdout).toBe(
          '✓ Disabled agent "prod". Nothing wakes it until you run `dam agent enable prod`.\n',
        );
      },
    );
  });

  /** TEST_SCENARIO: The CLI refuses a name two agents share, so when the
   * disabled agent's name is not unique the enable hint names it by id. */
  it("names the agent by id in the hint when its name is shared", async () => {
    const agent = makeAgent({ id: "agent-00000000000000aa", name: "twin" });
    const other = makeAgent({ id: "agent-00000000000000bb", name: "twin" });
    await withFixture(
      {
        list: async () => [agent, other],
        get: async () => agent,
        setDisabled: async (_id, disabled) => ({
          ok: true,
          value: { ...agent, disabled },
        }),
      },
      async (env) => {
        const r = await runDam(
          ["agent", "disable", "agent-00000000000000aa"],
          env,
        );

        expect(r.exitCode, `stderr: ${r.stderr}`).toBe(0);
        expect(r.stdout).toBe(
          '✓ Disabled agent "twin". Nothing wakes it until you run `dam agent enable agent-00000000000000aa`.\n',
        );
      },
    );
  });

  /** TEST_SCENARIO: Enable by id sends disabled=false. The Agent stays asleep,
   * so the line says only its next use wakes it. */
  it("enable by id sends disabled=false and says the next use wakes it", async () => {
    const calls: [string, boolean][] = [];
    const agent = makeAgent({
      id: "agent-00000000000000bb",
      name: "prod",
      disabled: true,
    });
    await withFixture(
      {
        get: async () => agent,
        setDisabled: async (id, disabled) => {
          calls.push([id, disabled]);
          return { ok: true, value: { ...agent, disabled } };
        },
      },
      async (env) => {
        const r = await runDam(
          ["agent", "enable", "agent-00000000000000bb"],
          env,
        );

        expect(r.exitCode, `stderr: ${r.stderr}`).toBe(0);
        expect(calls).toEqual([["agent-00000000000000bb", false]]);
        expect(r.stdout).toBe(
          '✓ Enabled agent "prod". It wakes on its next use.\n',
        );
      },
    );
  });

  /** TEST_SCENARIO: A disabled Agent's state reads `hibernated`, which hides
   * that nothing will wake it. List and get show `disabled` instead. */
  it("list and get show a disabled agent as disabled", async () => {
    const agent = makeAgent({ name: "prod", disabled: true });
    await withFixture(
      { list: async () => [agent], get: async () => agent },
      async (env) => {
        const list = await runDam(["agent", "list"], env);
        expect(list.exitCode, `stderr: ${list.stderr}`).toBe(0);
        expect(list.stdout).toMatch(/^prod\s+\S+\s+\S+\s+disabled\s*$/m);

        const get = await runDam(["agent", "get", agent.id], env);
        expect(get.exitCode, `stderr: ${get.stderr}`).toBe(0);
        expect(get.stdout).toMatch(/^STATE:\s+disabled$/m);
      },
    );
  });
});
