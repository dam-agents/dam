// TEST_OVERVIEW: a sub-agent's web search is held to its parent's. Builder is the parent and tester its sub-agent. The scenarios pin when web search control holds on an Agent, how its own rule and its parent's combine at each search, that turning the control on for a parent turns it on for its sub-agents and nobody turns it off for one under a parent that has it on, and that no reader of the setting reads it without the parent.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { parseInfraAgent } from "../../modules/agents/infrastructure/agent-mappers.js";
import {
  turnOnHeldWebSearchControl,
  webSearchControlOf,
} from "../../modules/agents/services/web-search-control.js";
import { webSearchStanding } from "../../modules/web-search/domain/search-standing.js";
import {
  memoryParents,
  stubAgentsService,
  unused,
} from "../helpers/agents-service-stub.js";
import type { createAgentsService } from "../../modules/agents/services/agents-service.js";

type AgentsDeps = Parameters<typeof createAgentsService>[0];

const BUILDER = "builder";
const TESTER = "tester";

function control(
  settings: Record<string, boolean>,
  parents: Record<string, string> = { [TESTER]: BUILDER },
) {
  const read: string[] = [];
  const of = webSearchControlOf({
    agentOf: async (agentId) => {
      read.push(agentId);
      return agentId in settings
        ? { spec: { webSearchControl: settings[agentId] } }
        : null;
    },
    parentOf: async (agentId) =>
      (parents as Record<string, string>)[agentId] ?? null,
  });
  return { of, read };
}

describe("web search control on an Agent", () => {
  it.each([
    ["its own is on", { [TESTER]: true, [BUILDER]: false }, true],
    ["only its parent's is on", { [TESTER]: false, [BUILDER]: true }, true],
    ["neither is on", { [TESTER]: false, [BUILDER]: false }, false],
    ["its parent is gone", { [TESTER]: false }, false],
  ])("holds on a sub-agent when %s: %s", async (_name, settings, on) => {
    expect(await control(settings).of(TESTER)).toBe(on);
  });

  it("holds on an Agent with no parent by its own setting alone", async () => {
    const off = control({ [BUILDER]: false }, {});
    expect(await off.of(BUILDER)).toBe(false);
    expect(off.read).toEqual([BUILDER]);
    expect(await control({ [BUILDER]: true }, {}).of(BUILDER)).toBe(true);
  });

  it("reads no parent when the Agent's own is on", async () => {
    const own = control({ [TESTER]: true, [BUILDER]: false });
    expect(await own.of(TESTER)).toBe(true);
    expect(own.read).toEqual([TESTER]);
  });

  it("fails the read when the parent cannot be read, never answering off", async () => {
    const of = webSearchControlOf({
      agentOf: async (agentId) =>
        agentId === TESTER ? { spec: {} } : Promise.reject(new Error("away")),
      parentOf: async () => BUILDER,
    });
    await expect(of(TESTER)).rejects.toThrow("away");
  });
});

describe("a sub-agent's web search rule with its parent's", () => {
  const allow = { kind: "allow" };
  const denied = (by: string) => ({ kind: "deny", by });
  const ask = (parentAgentId: string | null) => ({
    kind: "ask",
    parentAgentId,
  });
  type Verdict = "allow" | "deny" | null;
  it.each<[Verdict, Verdict, object]>([
    ["allow", "allow", allow],
    ["allow", null, ask(BUILDER)],
    [null, "allow", ask(null)],
    [null, null, ask(BUILDER)],
    ["deny", "allow", denied("agent")],
    ["allow", "deny", denied("parent")],
    ["deny", null, denied("agent")],
    [null, "deny", denied("parent")],
    ["deny", "deny", denied("agent")],
  ])("own %s and parent's %s: %j", (own, verdict, standing) => {
    expect(webSearchStanding(own, { id: BUILDER, verdict })).toEqual(standing);
  });

  it.each<[Verdict, object]>([
    ["allow", allow],
    ["deny", denied("agent")],
    [null, ask(null)],
  ])("with no parent, own %s alone: %j", (own, standing) => {
    expect(webSearchStanding(own, null)).toEqual(standing);
  });
});

describe("turning web search control on or off", () => {
  function service(
    settings: Record<string, boolean>,
    parents: Record<string, string>,
  ) {
    const stored = new Map(Object.entries(settings));
    const updateSpec = vi.fn(
      async (
        id: string,
        _owner: string | undefined,
        patch: Record<string, unknown>,
      ) => {
        if (patch.webSearchControl !== undefined)
          stored.set(id, patch.webSearchControl === true);
        return agentOf(id);
      },
    );
    const agentOf = (id: string) =>
      parseInfraAgent({
        metadata: {
          name: id,
          labels: { "agent-platform.ai/owner": "owner-1" },
        },
        spec: {
          name: id,
          image: "example.com/agent:latest",
          ...(stored.get(id) ? { webSearchControl: true } : {}),
        },
      });
    const { agents, pushRuntimeState } = stubAgentsService(() => ({}), {
      repo: unused<AgentsDeps["repo"]>({
        get: async (id) => agentOf(id),
        updateSpec,
      }),
      parents: memoryParents(parents),
    });
    return { agents, stored, updateSpec, pushRuntimeState };
  }
  const family = { [TESTER]: BUILDER, checker: BUILDER, other: "scratch" };

  it("turns it on for every sub-agent when it is turned on for the parent", async () => {
    const { agents, stored, pushRuntimeState } = service({}, family);
    await agents.update({ id: BUILDER, webSearchControl: true });
    expect(stored.get(TESTER)).toBe(true);
    expect(stored.get("checker")).toBe(true);
    expect(stored.get("other")).toBeUndefined();
    expect(pushRuntimeState).toHaveBeenCalledWith(TESTER);
    expect(pushRuntimeState).toHaveBeenCalledWith("checker");
  });

  it("leaves the sub-agents on when it is turned off for the parent", async () => {
    const { agents, stored } = service(
      { [BUILDER]: true, [TESTER]: true, checker: true },
      family,
    );
    await agents.update({ id: BUILDER, webSearchControl: false });
    expect(stored.get(BUILDER)).toBe(false);
    expect(stored.get(TESTER)).toBe(true);
    expect(stored.get("checker")).toBe(true);
  });

  it("is not turned off for a sub-agent while its parent has it on", async () => {
    const { agents, stored, updateSpec } = service(
      { [BUILDER]: true, [TESTER]: true },
      family,
    );
    await expect(
      agents.update({ id: TESTER, webSearchControl: false }),
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringMatching(/Turn it off for the parent first/),
    });
    expect(stored.get(TESTER)).toBe(true);
    expect(updateSpec).not.toHaveBeenCalled();
  });

  it("is turned off for a sub-agent once its parent has it off", async () => {
    const { agents, stored } = service({ [TESTER]: true }, family);
    await agents.update({ id: TESTER, webSearchControl: false });
    expect(stored.get(TESTER)).toBe(false);
  });

  it("touches no sub-agent for a change that leaves the control alone", async () => {
    const { agents, updateSpec } = service({}, family);
    await agents.update({ id: BUILDER, description: "builds things" });
    expect(updateSpec.mock.calls.map(([id]) => id)).toEqual([BUILDER]);
  });

  it("fails the change when a sub-agent cannot be turned on, so the owner sees it", async () => {
    const { agents, updateSpec } = service({}, family);
    const write = updateSpec.getMockImplementation()!;
    updateSpec.mockImplementation(async (id, owner, patch) => {
      if (id === TESTER) throw new Error("database is away");
      return write(id, owner, patch);
    });
    await expect(
      agents.update({ id: BUILDER, webSearchControl: true }),
    ).rejects.toThrow("database is away");
  });
});

describe("the sweep for Agents the control holds on without having it on", () => {
  type SweepDeps = Parameters<typeof turnOnHeldWebSearchControl>[0];
  const agent = (id: string, on: boolean, restricted = false) => ({
    id,
    owner: "owner-1",
    restricted,
    spec: on ? { webSearchControl: true } : {},
  });

  function sweep(agents: ReturnType<typeof agent>[], failing?: string) {
    const turnedOn: string[] = [];
    const delivered: string[] = [];
    const run = () =>
      turnOnHeldWebSearchControl({
        repo: unused<SweepDeps["repo"]>({
          list: async () =>
            agents as unknown as Awaited<ReturnType<SweepDeps["repo"]["list"]>>,
          updateSpec: async (id, _owner, patch) => {
            if (id === failing) throw new Error("database is away");
            if (patch.webSearchControl === true) turnedOn.push(id);
            return null;
          },
        }),
        parents: memoryParents({ [TESTER]: BUILDER, checker: BUILDER }),
        runtimeMutator: unused<SweepDeps["runtimeMutator"]>({
          bump: async () => 1,
          enqueueAfterCommit: async (id) => {
            delivered.push(id);
          },
        }),
      });
    return { run, turnedOn, delivered };
  }

  // TEST_SCENARIO: builder has the control on since before this release, and tester, its sub-agent, does not. checker, another sub-agent, has it. solo has no parent and no control.
  it("turns it on for a sub-agent whose parent has it on, and for nobody else", async () => {
    const { run, turnedOn, delivered } = sweep([
      agent(TESTER, false),
      agent(BUILDER, true),
      agent("checker", true),
      agent("solo", false),
    ]);
    await run();
    expect(turnedOn).toEqual([TESTER]);
    expect(delivered).toEqual([TESTER]);
  });

  it("turns it on for a Restricted Agent and for its sub-agent in one run", async () => {
    const { run, turnedOn } = sweep([
      agent(TESTER, false),
      agent(BUILDER, false, true),
    ]);
    await run();
    expect(turnedOn).toEqual([TESTER, BUILDER]);
  });

  it("goes on past an Agent that fails, and says so", async () => {
    const { run, turnedOn } = sweep(
      [agent(BUILDER, true), agent(TESTER, false), agent("checker", false)],
      TESTER,
    );
    await expect(run()).rejects.toThrow(
      "1 agent(s) not given web search control",
    );
    expect(turnedOn).toEqual(["checker"]);
  });
});

describe("the api-server's readers of the setting", () => {
  const SRC = new URL("../../", import.meta.url).pathname;
  const THE_READ = "modules/agents/services/web-search-control.ts";
  const THE_STORE = "modules/agent-store/rows.ts";
  const THE_WRITER = "modules/agents/services/agents-service.ts";
  const readsTheSetting = /\bspec\??\.webSearchControl\s*[!=]==/u;
  const sources = readdirSync(SRC, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
    .filter((entry) => !entry.parentPath.includes("__tests__"))
    .map((entry) => join(entry.parentPath, entry.name))
    .map((file) => ({
      path: relative(SRC, file),
      text: readFileSync(file, "utf8"),
    }));

  // TEST_SCENARIO: every source file of the api-server, searched for a read of an Agent's stored setting. Only the one read that adds the parent's may, the store, which writes a definition into its row, and the service that writes the setting and turns it on for sub-agents, so no reader can decide on a sub-agent's own setting and miss its parent's.
  it("reads the stored setting only where the parent's is read with it", () => {
    expect(
      sources
        .filter(({ text }) => readsTheSetting.test(text))
        .map(({ path }) => path)
        .sort(),
    ).toEqual([THE_STORE, THE_WRITER, THE_READ]);
  });
});
