// TEST_OVERVIEW: The environments composition root's own logic, against a fake repository, agents service and runtime mutator. Deleting an Agent deletes the Environments it owned and an Environment's own row, and no other owner's; the expiry sweep deletes only what expired, as each one's owner, never one kept with no expiry, and one failed delete does not stop the rest; an Environment's Agent left without its row is deleted too, and so is every Agent with a machine link and no parent row; a `start` command reaches the Environment as an openrc user service, quoted so the shell runs it as one command.
import { describe, expect, it } from "vitest";
import type { Agent, AgentsService } from "api-server-api";
import type { EnvironmentRecord } from "../../modules/environments/domain/environment.js";
import type { EnvironmentsRepository } from "../../modules/environments/infrastructure/environments-repository.js";
import {
  composeEnvironmentsOver,
  shellQuote,
  startItemCommand,
  type ListedAgent,
} from "../../modules/environments/compose.js";
import type { RuntimeMutator } from "../../modules/runtime-delivery/index.js";
import type { Principal } from "api-server-api";

const BY: Principal = {
  kind: "user",
  id: "alice",
  verifiedEmail: null,
  operator: false,
};

const NOW = new Date();
const PAST = new Date(NOW.getTime() - 60_000);
const LATER = new Date(NOW.getTime() + 86_400_000);

function record(
  agentId: string,
  owningAgentId: string,
  owner: string,
  expiresAt: Date | null = LATER,
): EnvironmentRecord {
  return {
    agentId,
    owningAgentId,
    owner,
    name: agentId,
    host: `${agentId}-abcdef`,
    endpoints: [],
    expiresAt,
    createdAt: NOW,
  };
}

function world(
  rows: EnvironmentRecord[],
  failDelete: string[] = [],
  cluster: ListedAgent[] = [],
  parented: string[] = [],
) {
  const asked: string[][] = [];
  const deletedAgents: [string, string][] = [];
  const forgotten: string[] = [];
  const events: { agentId: string; command: string }[] = [];
  const repo: EnvironmentsRepository = {
    insert: async (r) => void rows.push(r),
    get: async (id) => rows.find((r) => r.agentId === id) ?? null,
    getByHost: async (host) => rows.find((r) => r.host === host) ?? null,
    listByOwningAgent: async (id) => rows.filter((r) => r.owningAgentId === id),
    listByOwner: async (owner) => rows.filter((r) => r.owner === owner),
    listExpired: async (now) =>
      rows.filter((r) => r.expiresAt !== null && r.expiresAt < now),
    listAgentIds: async () => rows.map((r) => r.agentId),
    listOwningAgentIds: async () => [
      ...new Set(rows.map((r) => r.owningAgentId)),
    ],
    findByName: async (owning, name) =>
      rows.find((r) => r.owningAgentId === owning && r.name === name) ?? null,
    update: async () => {},
    delete: async (id) => {
      const i = rows.findIndex((r) => r.agentId === id);
      if (i >= 0) rows.splice(i, 1);
    },
  };
  const agentsFor = (owner: string) =>
    ({
      list: async () => [],
      get: async (id: string) =>
        ({ id, state: "running", spec: {} }) as unknown as Agent,
      createEnvironment: async (input: { name: string }) => ({
        ok: true,
        value: {
          id: "agent-new",
          name: input.name,
          state: "starting",
          spec: {},
        } as unknown as Agent,
      }),
      delete: async (id: string) => {
        if (failDelete.includes(id)) throw new Error("k8s down");
        deletedAgents.push([owner, id]);
      },
    }) as unknown as AgentsService;
  const runtimeMutator: RuntimeMutator = {
    bump: async (agentId, batch) => {
      for (const e of batch)
        events.push({
          agentId,
          command: (e.payload as { command: string }).command,
        });
      return 1;
    },
    supersede: async () => {},
    enqueueAfterCommit: async () => {},
  };
  const composition = composeEnvironmentsOver(
    repo,
    {
      agentsFor,
      runtimeMutator,
      config: {
        urlTemplate: null,
        expiryMaxDays: 30,
        idleTimeoutDefaultMin: 60,
        idleTimeoutMaxMin: 1440,
      },
      listAgents: async () => cluster,
      withParent: async (ids) => {
        asked.push([...ids]);
        return new Set(ids.filter((id) => parented.includes(id)));
      },
      editorsOf: async () => [],
      agentResource: async () => null,
      describeAgent: async () => null,
    },
    {
      ofAgent: async () => [],
      setOfAgent: async () => {},
      deleteOfAgent: async () => {},
      ofEnvironment: async () => [],
      ofEnvironments: async (ids) => new Map(ids.map((id) => [id, []])),
      setOfEnvironment: async () => {},
      agentsOfAgent: async () => [],
      setAgentsOfAgent: async () => {},
      agentsOfEnvironment: async () => [],
      agentsOfEnvironments: async (ids) => new Map(ids.map((id) => [id, []])),
      setAgentsOfEnvironment: async () => {},
      environmentsSharedWith: async () => [],
      recordVisit: async () => {},
      lastOpened: async () => new Map(),
      forgetMemberAgent: async (id) => void forgotten.push(id),
      listMemberAgentIds: async () => ["agent-qa"],
    },
  );
  return { rows, deletedAgents, events, composition, forgotten, asked };
}

describe("the cleanup source", () => {
  // TEST_SCENARIO: a deleted parent takes each of its Environments with it, as their owner, and leaves another agent's Environments alone.
  it("deletes the Environments of a deleted parent, and no others", async () => {
    const { rows, deletedAgents, composition } = world([
      record("agent-env1", "agent-owning", "alice"),
      record("agent-env2", "agent-owning", "alice"),
      record("agent-other", "agent-someone", "bob"),
    ]);

    expect((await composition.cleanupSource.listAgentIds()).sort()).toEqual(
      [
        "agent-env1",
        "agent-env2",
        "agent-other",
        "agent-owning",
        "agent-qa",
        "agent-someone",
      ].sort(),
    );
    await composition.cleanupSource.cleanup("agent-owning");

    expect(deletedAgents).toEqual([
      ["alice", "agent-env1"],
      ["alice", "agent-env2"],
    ]);
    expect(rows.map((r) => r.agentId)).toEqual(["agent-other"]);
  });

  // TEST_SCENARIO: a deleted Agent is taken off every list that names it, so a later Agent can never be let in by a list entry it did not earn.
  it("takes a deleted Agent off every list", async () => {
    const { composition, forgotten } = world([]);
    await composition.cleanupSource.cleanup("agent-qa");
    expect(forgotten).toEqual(["agent-qa"]);
  });

  // TEST_SCENARIO: a deleted Environment's own Agent is already gone; only its row is left to delete, and no other Agent is touched.
  it("deletes an Environment's own row when its Agent is deleted", async () => {
    const { rows, deletedAgents, composition } = world([
      record("agent-env1", "agent-owning", "alice"),
    ]);

    await composition.cleanupSource.cleanup("agent-env1");

    expect(deletedAgents).toEqual([]);
    expect(rows).toEqual([]);
  });
});

describe("the expiry sweep", () => {
  // TEST_SCENARIO: only an expired Environment is deleted, as its own owner, and one kept with no expiry never is; a delete that fails is logged and the sweep goes on, and the failed one is tried again on the next sweep.
  it("deletes what expired, as its owner, past a failed delete", async () => {
    const { rows, deletedAgents, composition } = world(
      [
        record("agent-gone1", "agent-owning", "alice", PAST),
        record("agent-stuck", "agent-owning", "alice", PAST),
        record("agent-gone2", "agent-other", "bob", PAST),
        record("agent-kept", "agent-owning", "alice", LATER),
        record("agent-forever", "agent-owning", "alice", null),
      ],
      ["agent-stuck"],
    );

    await composition.sweepExpired();

    expect(deletedAgents).toEqual([
      ["alice", "agent-gone1"],
      ["bob", "agent-gone2"],
    ]);
    expect(rows.map((r) => r.agentId).sort()).toEqual([
      "agent-forever",
      "agent-kept",
      "agent-stuck",
    ]);
  });
});

describe("the orphan sweep", () => {
  // TEST_SCENARIO: a create that died between writing the Agent and its row leaves an Environment's Agent, with its parent recorded, that nothing else lists or deletes; the sweep deletes it, as its owner, once it is older than a create takes, and leaves a young one, one with a row and an ordinary agent alone.
  it("deletes an old Environment's Agent with no row, and nothing else", async () => {
    const old = new Date(Date.now() - 60 * 60_000);
    const env = (id: string, createdAt: Date): ListedAgent => ({
      id,
      owner: "alice",
      environmentOf: "agent-owning",
      linkFrom: "agent-owning",
      createdAt,
    });
    const { deletedAgents, composition } = world(
      [record("agent-env-kept", "agent-owning", "alice")],
      [],
      [
        env("agent-env-orphan", old),
        env("agent-env-young", new Date()),
        env("agent-env-kept", old),
        { id: "agent-owning", owner: "alice", createdAt: old },
      ],
      ["agent-env-orphan", "agent-env-young", "agent-env-kept"],
    );

    await composition.sweepExpired();

    expect(deletedAgents).toEqual([["alice", "agent-env-orphan"]]);
  });

  // TEST_SCENARIO: only its parent opens a link into an Agent's machine, and every such Agent is a sub-agent with its parent recorded, so one with a machine link and no parent row, such as an Environment of a sub-agent, which migration 0018 gave none, is deleted, as its owner, whatever its age, and one failed delete does not stop the rest. An Environment with its parent row, and an Agent with no machine link, sub-agent or not, are left alone, and only the Agents with a machine link are asked about.
  it("deletes every Agent with a machine link and no parent row, and nothing else", async () => {
    const old = new Date(Date.now() - 60 * 60_000);
    const { deletedAgents, composition, asked } = world(
      [
        record("agent-env", "agent-owning", "alice"),
        record("agent-env-of-sub", "agent-sub", "alice"),
      ],
      ["agent-stuck"],
      [
        {
          id: "agent-stuck",
          owner: "alice",
          linkFrom: "agent-owning",
          createdAt: old,
        },
        {
          id: "agent-env-of-sub",
          owner: "alice",
          environmentOf: "agent-sub",
          linkFrom: "agent-sub",
          createdAt: new Date(),
        },
        {
          id: "agent-launched",
          owner: "bob",
          linkFrom: "agent-bobs",
          createdAt: old,
        },
        {
          id: "agent-env",
          owner: "alice",
          environmentOf: "agent-owning",
          linkFrom: "agent-owning",
          createdAt: old,
        },
        { id: "agent-sub", owner: "alice", createdAt: old },
        { id: "agent-owning", owner: "alice", createdAt: old },
      ],
      ["agent-env", "agent-sub"],
    );

    await composition.sweepExpired();

    expect(deletedAgents).toEqual([
      ["alice", "agent-env-of-sub"],
      ["bob", "agent-launched"],
    ]);
    expect(asked).toEqual([
      ["agent-stuck", "agent-env-of-sub", "agent-launched", "agent-env"],
    ]);
  });
});

describe("the start command", () => {
  // TEST_SCENARIO: the start command reaches the Environment as one shell command that writes it as an openrc user service in ~/.config/rc, on at boot and started now; the command stays one argument of sh -c, single-quoted so neither the workspace shell nor openrc splits or expands it.
  it("delivers the start command as an openrc user service", async () => {
    const { events, composition } = world([]);
    const env = await composition
      .environmentsFor("alice")
      .create(
        "agent-owning",
        {
          name: "pr-1",
          endpoints: [{ name: "app", port: 80 }],
          start: "echo 'hi' && $HOME/run",
        },
        BY,
      )
      .catch((e: unknown) => e);

    expect(env).not.toBeInstanceOf(Error);
    expect(events).toHaveLength(1);
    expect(events[0]!.command).toBe(startItemCommand("echo 'hi' && $HOME/run"));
    expect(events[0]!.command).toContain(
      "ln -sfn $HOME/.config/rc/init.d/start $HOME/.config/rc/runlevels/default/start",
    );
    expect(events[0]!.command).toContain("rc-service --user start start");
    expect(shellQuote("a'b")).toBe(`'a'\\''b'`);
  });
});
