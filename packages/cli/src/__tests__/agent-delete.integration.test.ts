// TEST_OVERVIEW: `dam agent delete` asks before it deletes an Agent on a terminal, and deleting an Agent deletes its sub-agents, so the question names each sub-agent that goes with it. An Agent with none is asked about as before; when the list of Agents cannot be read, the question says any sub-agents go too. The `--json` answer stays `{ deleted, id, name, alreadyGone }`, since the server's answer names no sub-agent.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const prompts: string[] = [];
let answer = false;
vi.mock("../modules/shared/prompt.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../modules/shared/prompt.js")>()),
  confirm: vi.fn(async (question: string) => {
    prompts.push(question);
    return answer;
  }),
}));

import { ROLES, type Agent, type AgentWithAccess } from "api-server-api";
import { makeAgent, withFakeApiServer } from "./fake-api-server.js";
import { runDam } from "./run-dam.js";

const BUILDER = makeAgent({ id: "agent-00000000000000aa", name: "builder" });
const TESTER = makeAgent({ id: "agent-00000000000000bb", name: "tester" });
const CHECKER = makeAgent({ id: "agent-00000000000000cc", name: "checker" });
const SCRATCH = makeAgent({ id: "agent-00000000000000dd", name: "scratch" });

const owned = (agent: Agent, parentId: string | null): AgentWithAccess => ({
  agent,
  access: { role: "owner", editors: [], permissions: [...ROLES.owner] },
  parentId,
});

const LISTED = [
  owned(BUILDER, null),
  owned(TESTER, BUILDER.id),
  owned(CHECKER, BUILDER.id),
  owned(SCRATCH, null),
];

describe("dam agent delete (integration)", () => {
  let deleted: string[];
  const isTTY = process.stdin.isTTY;

  beforeEach(() => {
    deleted = [];
    prompts.length = 0;
    answer = false;
  });

  afterEach(() => {
    process.stdin.isTTY = isTTY;
  });

  function run(
    args: string[],
    listWithAccess: () => Promise<AgentWithAccess[]> = async () => LISTED,
  ) {
    process.stdin.isTTY = true;
    return withFakeApiServer(
      {
        agents: {
          list: async () => LISTED.map(({ agent }) => agent),
          get: async (id) =>
            LISTED.find(({ agent }) => agent.id === id)?.agent ?? null,
          listWithAccess,
          delete: async (id) => {
            deleted.push(id);
          },
        },
        ctx: { connections: { refuseKeyDeletingLimitHolder: async () => {} } },
      },
      ({ env }) => runDam(["agent", "delete", ...args], env),
    );
  }

  // TEST_SCENARIO: deleting builder asks, naming tester and checker, its two sub-agents; answering no deletes nothing.
  it("names the sub-agents that go with the agent", async () => {
    const r = await run(["builder"]);

    expect(r.exitCode, `stderr: ${r.stderr}`).toBe(0);
    expect(prompts).toEqual([
      'Delete agent "builder" and its sub-agents "tester" and "checker"? This destroys all persistent data and cannot be undone.',
    ]);
    expect(deleted).toEqual([]);
  });

  // TEST_SCENARIO: scratch has no sub-agents; the question is the one it always was, and yes deletes it.
  it("asks as before about an agent with none", async () => {
    answer = true;
    const r = await run(["scratch"]);

    expect(r.exitCode, `stderr: ${r.stderr}`).toBe(0);
    expect(prompts).toEqual([
      'Delete agent "scratch"? This destroys all persistent data and cannot be undone.',
    ]);
    expect(deleted).toEqual([SCRATCH.id]);
  });

  // TEST_SCENARIO: the list of Agents fails while asking; the question says any sub-agents go too rather than naming none.
  it("says any sub-agents go when the list cannot be read", async () => {
    const r = await run(["agent-00000000000000aa"], async () => {
      throw new Error("store down");
    });

    expect(prompts).toEqual([
      'Delete agent "builder" and any sub-agents it has? This destroys all persistent data and cannot be undone.',
    ]);
    expect(r.exitCode, `stderr: ${r.stderr}`).toBe(0);
  });

  // TEST_SCENARIO: with --yes and --json the answer keeps its fields and names no sub-agent, since the server's answer names none.
  it("keeps the JSON answer as it was", async () => {
    const r = await run(["builder", "--yes", "--json"]);

    expect(r.exitCode, `stderr: ${r.stderr}`).toBe(0);
    expect(prompts).toEqual([]);
    expect(deleted).toEqual([BUILDER.id]);
    expect(JSON.parse(r.stdout)).toEqual({
      deleted: true,
      id: BUILDER.id,
      name: "builder",
      alreadyGone: false,
    });
  });
});
