// TEST_OVERVIEW: An owning Agent creates, lists, changes, wakes and deletes its own Apps through the `dam` CLI, which reaches the account-level Apps service by the App's id, and the owner lists all of them, changes, shares and deletes them. An App is a sub-agent of its parent, made by the Agents service with no Connection, beside a row with its host label, endpoints and expiry; each refusal of the Agents service is answered with its own message and code; an endpoint may name a readiness path, set at create and changed at update by endpoint name. Only people decide who may open one: the owner names Agent Environment Members for every App of an agent and Environment Members for one, while the agent reads only how many people may open each. The cap of sub-agents and Apps per agent, the expiry bound, the rule that an App owns no App and name uniqueness are enforced; an update with nothing to change, an expiry that is no date and an idle timeout of zero are refused; a disabled App does not wake; an App is never listed as an agent; a `start` command becomes a Startup Item; another owner's App is not found. Each endpoint's address is `<endpoint>-<host>` under the install's environments URL, and the host label fits a DNS label with the longest endpoint name.
import { describe, expect, it, vi } from "vitest";

const securityLog = vi.hoisted(() => vi.fn());
vi.mock("../../core/security-log.js", () => ({ securityLog }));
import {
  environmentEndpointsSchema,
  environmentExpirySchema,
  environmentUpdateInputSchema,
  listedAgents,
  type Agent,
  type AgentsService,
  type AgentUpdateInput,
  type EnvironmentAgentCreateInput,
  type EnvironmentAgentCreateResult,
  environmentIdleTimeoutSchema,
  accountOfUser,
} from "api-server-api";
import {
  clampExpiry,
  clampIdleTimeout,
  DAY_MS,
  endpointUrl,
  environmentHost,
  HOST_LABEL_MAX,
  type EnvironmentRecord,
} from "../../modules/environments/domain/environment.js";
import type { EnvironmentsRepository } from "../../modules/environments/infrastructure/environments-repository.js";
import type { MembersRepository } from "../../modules/environments/infrastructure/members-repository.js";
import { createEnvironmentsService } from "../../modules/environments/services/environments-service.js";
import type { Principal } from "api-server-api";

const BY: Principal = {
  kind: "user",
  id: "alice",
  verifiedEmail: null,
  operator: false,
};

type EnvironmentAgentCreateError = Extract<
  EnvironmentAgentCreateResult,
  { ok: false }
>["error"];

const OWNER = "owner-1";
const NOW = new Date("2026-10-19T12:00:00Z");

function memoryRepo(): EnvironmentsRepository & { rows: EnvironmentRecord[] } {
  const rows: EnvironmentRecord[] = [];
  return {
    rows,
    insert: async (r) => void rows.push({ ...r }),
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
    update: async (id, patch) => {
      const r = rows.find((x) => x.agentId === id);
      if (r) Object.assign(r, patch);
    },
    delete: async (id) => {
      const i = rows.findIndex((r) => r.agentId === id);
      if (i >= 0) rows.splice(i, 1);
    },
  };
}

function memoryMembers(seed: Record<string, string[]> = {}) {
  const agentLists = new Map(Object.entries(seed));
  const environmentLists = new Map<string, string[]>();
  const agentAgentLists = new Map<string, string[]>();
  const environmentAgentLists = new Map<string, string[]>();
  const visits = new Map<string, Date>();
  const repo: MembersRepository = {
    ofAgent: async (id) => agentLists.get(id) ?? [],
    setOfAgent: async (id, emails) => void agentLists.set(id, emails),
    deleteOfAgent: async (id) => void agentLists.delete(id),
    ofEnvironment: async (id) => environmentLists.get(id) ?? [],
    ofEnvironments: async (ids) =>
      new Map(ids.map((id) => [id, environmentLists.get(id) ?? []])),
    setOfEnvironment: async (id, emails) =>
      void environmentLists.set(id, emails),
    agentsOfAgent: async (id) => agentAgentLists.get(id) ?? [],
    setAgentsOfAgent: async (id, ids) => void agentAgentLists.set(id, ids),
    agentsOfEnvironment: async (id) => environmentAgentLists.get(id) ?? [],
    agentsOfEnvironments: async (ids) =>
      new Map(ids.map((id) => [id, environmentAgentLists.get(id) ?? []])),
    setAgentsOfEnvironment: async (id, ids) =>
      void environmentAgentLists.set(id, ids),
    environmentsSharedWith: async () => [],
    recordVisit: async (env, agent, at) =>
      void visits.set(`${env}|${agent}`, at),
    lastOpened: async (envs, agents) => {
      const out = new Map<string, Date>();
      for (const [key, at] of visits) {
        const [env, agent] = key.split("|") as [string, string];
        if (!envs.includes(env) || !agents.includes(agent)) continue;
        if (!out.has(agent) || out.get(agent)! < at) out.set(agent, at);
      }
      return out;
    },
    forgetMemberAgent: async () => undefined,
    listMemberAgentIds: async () => [],
  };
  return {
    repo,
    agentLists,
    environmentLists,
    agentAgentLists,
    environmentAgentLists,
    visits,
  };
}

// UNIT_BOUNDARY_DESCRIPTION: other owners' Agents, by id, as the agent directory reads them across owners.
const OTHER_AGENTS: Record<
  string,
  {
    name: string;
    ownerName: string | null;
    environment: boolean;
    restricted: boolean;
  }
> = {
  "agent-qa00000000000001": {
    name: "qa",
    ownerName: "Bob",
    environment: false,
    restricted: false,
  },
  "agent-env0000000000099": {
    name: "dev · pr-1",
    ownerName: "Bob",
    environment: true,
    restricted: false,
  },
  "agent-vault00000000001": {
    name: "vault",
    ownerName: "Bob",
    environment: false,
    restricted: true,
  },
};

/* UNIT_BOUNDARY_DESCRIPTION: the Agents service as the Apps service calls it. `createEnvironment` makes the App's Agent, counted against `max` like the parent's sub-agents, or answers the `refusal` a test gives it; `wake` answers "disabled" for an Agent a test puts in `disabled`. */
function fakeAgents(
  seed: Partial<Agent>[],
  opts: { max?: number; refusal?: EnvironmentAgentCreateError } = {},
) {
  const agents = new Map<string, Agent>(
    seed.map((a) => [a.id!, { state: "running", ...a } as Agent]),
  );
  const created: EnvironmentAgentCreateInput[] = [];
  const updated: AgentUpdateInput[] = [];
  const deleted: string[] = [];
  const woken: string[] = [];
  const disabled = new Set<string>();
  let n = 0;
  const service = {
    list: async () => [...agents.values()],
    get: async (id: string) => agents.get(id) ?? null,
    createEnvironment: async (input: EnvironmentAgentCreateInput) => {
      if (opts.refusal) return { ok: false, error: opts.refusal };
      const limit = opts.max ?? 10;
      const held = [...agents.values()].filter(
        (a) => a.spec.environmentOf === input.parentId,
      ).length;
      if (held >= limit)
        return { ok: false, error: { type: "TooMany", limit } };
      created.push(input);
      const id = `agent-env${String(++n).padStart(13, "0")}`;
      const agent = {
        id,
        name: input.name,
        state: "starting",
        effectiveHibernationTimeoutMin: input.hibernationTimeoutMin,
        spec: {
          backend: { type: "vm" },
          environmentOf: input.parentId,
        },
      } as unknown as Agent;
      agents.set(id, agent);
      return { ok: true, value: agent };
    },
    update: async (input: AgentUpdateInput) => {
      updated.push(input);
      const agent = agents.get(input.id);
      if (!agent) return null;
      if (typeof input.hibernationTimeoutMin === "number")
        agent.effectiveHibernationTimeoutMin = input.hibernationTimeoutMin;
      return agent;
    },
    delete: async (id: string) => {
      deleted.push(id);
      agents.delete(id);
    },
    wake: async (id: string) => {
      if (disabled.has(id))
        return { ok: false, error: { type: "AgentDisabled" } };
      woken.push(id);
      return { ok: true, value: agents.get(id) };
    },
  } as unknown as AgentsService;
  return { service, created, updated, deleted, woken, disabled };
}

const vmOwning = {
  id: "agent-owning0000000001",
  name: "dev",
  spec: { backend: { type: "vm" } },
} as unknown as Partial<Agent>;

function setup(
  opts: {
    agents?: Partial<Agent>[];
    max?: number;
    refusal?: EnvironmentAgentCreateError;
    agentMembers?: Record<string, string[]>;
    editors?: string[];
    restricted?: boolean;
    as?: {
      owner: string;
      repo: ReturnType<typeof memoryRepo>;
      agents: ReturnType<typeof fakeAgents>;
    };
  } = {},
) {
  const repo = opts.as?.repo ?? memoryRepo();
  const agents = fakeAgents(opts.agents ?? [vmOwning], {
    ...(opts.max !== undefined ? { max: opts.max } : {}),
    ...(opts.refusal ? { refusal: opts.refusal } : {}),
  });
  const starts: [string, string][] = [];
  const members = memoryMembers(opts.agentMembers);
  const service = createEnvironmentsService({
    owner: opts.as?.owner ?? OWNER,
    repo,
    members: members.repo,
    editorsOf: async () => opts.editors ?? [],
    agentResource: async () => null,
    directory: {
      describe: async (id) =>
        OTHER_AGENTS[id] ??
        (id === vmOwning.id
          ? {
              name: "dev",
              ownerName: "Alice",
              environment: false,
              restricted: opts.restricted ?? false,
            }
          : null),
      environmentState: async () => "running",
    },
    agents: agents.service,
    appAgent: async (record) =>
      (await (opts.as?.agents ?? agents).service.get(record.agentId)) ?? null,
    config: {
      urlTemplate: "https://{host}.env.example.com",
      expiryMaxDays: 30,
      idleTimeoutDefaultMin: 60,
      idleTimeoutMaxMin: 1440,
    },
    startCommand: async (id, command) => void starts.push([id, command]),
    now: () => NOW,
  });
  return { repo, agents, starts, woken: agents.woken, service, members };
}

describe("creating an App", () => {
  // TEST_SCENARIO: an App is created with no Connection: the create asks the Agents service to grant none, whatever the parent holds. The parent passes a Connection on afterwards, only as it holds it.
  it("grants no connection", async () => {
    const { service, agents } = setup();
    const endpoints = [{ name: "app", port: 4444 }];

    await service.create(vmOwning.id!, { name: "a", endpoints }, BY);
    await service.create(
      vmOwning.id!,
      { name: "b", endpoints, start: "run" },
      BY,
    );

    expect(agents.created.map((c) => c.connectionIds)).toEqual([[], []]);
  });

  // TEST_SCENARIO: the Agents service refuses the App, for each reason it has: the parent is gone, is an App, is a sub-agent, does not hold a connection named, or holds as many sub-agents and Apps as it may. Each reason is answered with its own message and code, and nothing is recorded.
  it.each([
    [{ type: "ParentNotFound" }, "NOT_FOUND", /no such agent/],
    [
      { type: "ParentHoldsNone", why: "environment" },
      "BAD_REQUEST",
      /an App cannot own Apps/,
    ],
    [
      { type: "ParentHoldsNone", why: "subAgent" },
      "BAD_REQUEST",
      /a sub-agent makes no App: an App is a sub-agent, and sub-agents are one level deep/,
    ],
    [
      { type: "NotHeld", connectionId: "conn-x" },
      "BAD_REQUEST",
      /conn-x is not a connection this agent holds/,
    ],
    [
      { type: "TooMany", limit: 3 },
      "PRECONDITION_FAILED",
      /this agent already holds 3 sub-agents and Apps, the most it may; delete one first/,
    ],
  ] satisfies [EnvironmentAgentCreateError, string, RegExp][])(
    "answers the refusal %j with its own message",
    async (refusal, code, message) => {
      const { service, repo, starts } = setup({ refusal });

      const made = service.create(
        vmOwning.id!,
        {
          name: "pr-1",
          endpoints: [{ name: "app", port: 80 }],
          start: "docker compose up",
        },
        BY,
      );

      await expect(made).rejects.toMatchObject({ code });
      await expect(made).rejects.toThrow(message);
      expect(repo.rows).toEqual([]);
      expect(starts).toEqual([]);
    },
  );

  // TEST_SCENARIO: the App is made by the Agents service as a sub-agent of its parent, with its name, description and idle window and no connection. Its endpoints get addresses under the install's URL, its start command becomes a Startup Item, and it expires a week from now by default.
  it("creates a vm Agent naming its owner, with addresses, a start command and a default expiry", async () => {
    const { service, agents, starts, repo } = setup();

    const env = await service.create(
      vmOwning.id!,
      {
        name: "pr-42",
        endpoints: [
          { name: "app", port: 4444 },
          { name: "keycloak", port: 8080 },
        ],
        start: "docker compose up",
      },
      BY,
    );

    expect(agents.created[0]).toEqual({
      parentId: vmOwning.id,
      name: "dev · pr-42",
      description: "App pr-42 of dev",
      hibernationTimeoutMin: 60,
      connectionIds: [],
    });
    const host = repo.rows[0]!.host;
    expect(host).toMatch(/^pr-42-[0-9a-f]{6}$/);
    expect(env.endpoints).toEqual([
      { name: "app", port: 4444, url: `https://app-${host}.env.example.com` },
      {
        name: "keycloak",
        port: 8080,
        url: `https://keycloak-${host}.env.example.com`,
      },
    ]);
    expect(starts).toEqual([[env.id, "docker compose up"]]);
    expect(env.expiresAt).toBe(
      new Date(NOW.getTime() + 7 * DAY_MS).toISOString(),
    );
    expect(env.peopleWhoMayOpen).toBe(0);
    expect(env.idleTimeoutMin).toBe(60);
  });

  // TEST_SCENARIO: the App's machine serves its own parts on three ports, so an endpoint on one would never answer: the call is refused with the reason, for the CLI and any other caller.
  it("refuses an endpoint on a port the App's machine uses itself", () => {
    const on = (port: number) =>
      environmentEndpointsSchema.safeParse([{ name: "web", port }]);
    for (const port of [8080, 5999, 24180])
      expect(on(port).error?.issues[0]?.message).toContain(
        `port ${port} is taken`,
      );
    expect(on(8000).success).toBe(true);
  });

  // TEST_SCENARIO: an App's services take far longer to come back than an agent's, so its parent may give it an idle timeout of its own; one past the install's maximum is cut down to it, and zero minutes is refused before any Agent is created, since only "never" turns sleep off.
  it("takes an idle timeout, cut to the maximum, and refuses zero", async () => {
    const { service, agents } = setup();
    const endpoints = [{ name: "app", port: 80 }];

    const short = await service.create(
      vmOwning.id!,
      {
        name: "a",
        endpoints,
        idleTimeoutMin: 90,
      },
      BY,
    );
    const long = await service.create(
      vmOwning.id!,
      {
        name: "b",
        endpoints,
        idleTimeoutMin: 3 * 1440,
      },
      BY,
    );
    await expect(
      service.create(
        vmOwning.id!,
        { name: "c", endpoints, idleTimeoutMin: 0 },
        BY,
      ),
    ).rejects.toThrow(/at least one minute/);

    expect(agents.created.map((c) => c.hibernationTimeoutMin)).toEqual([
      90, 1440,
    ]);
    expect([short.idleTimeoutMin, long.idleTimeoutMin]).toEqual([90, 1440]);
    expect(
      (await service.ofAgent(vmOwning.id!)).map((e) => [
        e.name,
        e.idleTimeoutMin,
      ]),
    ).toEqual([
      ["a", 90],
      ["b", 1440],
    ]);
  });

  // TEST_SCENARIO: AC-3 — the parent creates an App that never sleeps, for a server people rely on: its Agent is written with a zero hibernation timeout, which the controller reads as never sleeping, the install's maximum does not cut it, and the agent's list says "never"; a later update gives it a timeout again.
  it("creates an App that never sleeps, and gives it a timeout again", async () => {
    const { service, agents } = setup();

    const env = await service.create(
      vmOwning.id!,
      {
        name: "mcp",
        endpoints: [{ name: "app", port: 80 }],
        idleTimeoutMin: "never",
      },
      BY,
    );

    expect(agents.created[0]!.hibernationTimeoutMin).toBe(0);
    expect(env.idleTimeoutMin).toBe("never");
    expect((await service.ofAgent(vmOwning.id!))[0]!.idleTimeoutMin).toBe(
      "never",
    );
    expect((await service.listAll())[0]!.idleTimeoutMin).toBe("never");

    const changed = await service.update(env.id, { idleTimeoutMin: 90 });
    expect(agents.updated.at(-1)).toEqual({
      id: env.id,
      hibernationTimeoutMin: 90,
    });
    expect(changed.idleTimeoutMin).toBe(90);
    const again = await service.update(env.id, { idleTimeoutMin: "never" });
    expect(agents.updated.at(-1)!.hibernationTimeoutMin).toBe(0);
    expect(again.idleTimeoutMin).toBe("never");
  });

  // TEST_SCENARIO: #6318 — the owner keeps an App awake from the app, and lets one the agent kept awake sleep again: it then takes the install's default idle timeout for Apps; another owner's App is not found.
  it("lets the owner keep an App awake or let it sleep again", async () => {
    const { service, agents } = setup();
    const env = await service.create(
      vmOwning.id!,
      {
        name: "mcp",
        endpoints: [{ name: "app", port: 80 }],
        idleTimeoutMin: "never",
      },
      BY,
    );

    const asleep = await service.setAwake(env.id, false);
    expect(agents.updated.at(-1)).toEqual({
      id: env.id,
      hibernationTimeoutMin: 60,
    });
    expect(asleep.idleTimeoutMin).toBe(60);

    const awake = await service.setAwake(env.id, true);
    expect(agents.updated.at(-1)!.hibernationTimeoutMin).toBe(0);
    expect(awake.idleTimeoutMin).toBe("never");

    await expect(service.setAwake("agent-nope", true)).rejects.toThrow(
      /no such App/,
    );
  });

  // TEST_SCENARIO: an App cannot own an App in turn, so a create for an App as the owning Agent is refused before the Agents service is asked.
  it("refuses an App as the owner", async () => {
    const env = {
      id: "agent-environment00001",
      name: "e",
      spec: { backend: { type: "vm" }, environmentOf: vmOwning.id },
    } as unknown as Partial<Agent>;
    const { service, agents } = setup({ agents: [env] });
    const endpoints = [{ name: "app", port: 80 }];

    await expect(
      service.create(env.id!, { name: "a", endpoints }, BY),
    ).rejects.toThrow(/cannot own/);
    expect(agents.created).toHaveLength(0);
  });

  // TEST_SCENARIO: an agent holds at most the install's number of sub-agents and Apps together, which the Agents service counts, and each App name once, refused as a conflict.
  it("refuses a name it already uses and an App past the cap", async () => {
    const { service } = setup({ max: 1 });
    const endpoints = [{ name: "app", port: 80 }];
    await service.create(vmOwning.id!, { name: "a", endpoints }, BY);

    const again = service.create(vmOwning.id!, { name: "a", endpoints }, BY);
    await expect(again).rejects.toThrow(/already exists/);
    await expect(again).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(
      service.create(vmOwning.id!, { name: "b", endpoints }, BY),
    ).rejects.toThrow(/the most it may/);
  });

  // TEST_SCENARIO: a record that cannot be written leaves no App's Agent behind.
  it("deletes the Agent again when its row cannot be written", async () => {
    const { service, repo, agents } = setup();
    repo.insert = async () => {
      throw new Error("db down");
    };

    await expect(
      service.create(
        vmOwning.id!,
        {
          name: "a",
          endpoints: [{ name: "app", port: 80 }],
        },
        BY,
      ),
    ).rejects.toThrow("db down");
    expect(agents.deleted).toHaveLength(1);
  });
});

describe("changing and deleting Apps", () => {
  // TEST_SCENARIO: the parent and the owner change and delete an App by its id, the same calls for both; an expiry past the install's maximum is cut to it, one in the past refused.
  it("extends and deletes", async () => {
    const { service, agents, repo } = setup();
    const env = await service.create(
      vmOwning.id!,
      {
        name: "a",
        endpoints: [{ name: "app", port: 80 }],
      },
      BY,
    );

    const updated = await service.update(env.id, {
      expiresAt: new Date(NOW.getTime() + 90 * DAY_MS),
    });
    expect(updated.expiresAt).toBe(
      new Date(NOW.getTime() + 30 * DAY_MS).toISOString(),
    );
    await expect(
      service.update(env.id, { expiresAt: new Date(NOW.getTime() - 1) }),
    ).rejects.toThrow(/future/);

    await service.delete(env.id, BY);
    expect(agents.deleted).toEqual([env.id]);
    expect(repo.rows).toHaveLength(0);
  });

  // TEST_SCENARIO: the security log names who created and who deleted an App, a person or an Agent, as the call came in, not the account the service serves.
  it("logs who created and who deleted an App", async () => {
    const { service } = setup();
    const agent: Principal = {
      kind: "agent",
      id: vmOwning.id!,
      account: { kind: "account", id: accountOfUser(OWNER), owner: OWNER },
    };
    securityLog.mockClear();

    const env = await service.create(
      vmOwning.id!,
      { name: "a", endpoints: [{ name: "app", port: 80 }] },
      agent,
    );
    await service.delete(env.id, BY);

    expect(
      securityLog.mock.calls.map(([, event, fields]) => [
        event,
        (fields as { actor: string }).actor,
        (fields as { actorKind: string }).actorKind,
      ]),
    ).toEqual([
      ["environment.create", vmOwning.id, "agent"],
      ["environment.delete", "alice", "user"],
    ]);
  });

  // TEST_SCENARIO: an update whose idle timeout is refused writes nothing, not even the expiry it also carried; zero minutes is refused at the call, since "never" is how an App is kept awake.
  it("writes nothing when part of an update is refused", async () => {
    const { service, repo } = setup();
    const env = await service.create(
      vmOwning.id!,
      { name: "a", endpoints: [{ name: "app", port: 80 }] },
      BY,
    );
    const before = repo.rows[0]?.expiresAt;

    await expect(
      service.update(env.id, {
        expiresAt: new Date(NOW.getTime() + 2 * DAY_MS),
        idleTimeoutMin: 0,
      }),
    ).rejects.toThrow(/at least one minute/);
    expect(repo.rows[0]?.expiresAt).toEqual(before);
    expect(environmentIdleTimeoutSchema.safeParse(0).success).toBe(false);
  });

  // TEST_SCENARIO: AC-1, AC-2 — the owner and its parent may both keep an App with no expiry, through the same update, and the last change wins, whoever made it: the agent creates one that never expires, the owner gives it a date, the agent turns it off again, and the owner does too. A kept one has no expiry in its row, the agent's view reads "never" and the owner's list null, as an artifact kept with no expiry.
  it("keeps an App with no expiry, the last change winning", async () => {
    const { service, repo } = setup();

    const env = await service.create(
      vmOwning.id!,
      {
        name: "mcp",
        endpoints: [{ name: "app", port: 80 }],
        expiresAt: "never",
      },
      BY,
    );
    expect(env.expiresAt).toBe("never");
    expect(repo.rows[0]!.expiresAt).toBeNull();
    expect((await service.listAll())[0]!.expiresAt).toBeNull();

    const dated = await service.update(env.id, {
      expiresAt: new Date(NOW.getTime() + DAY_MS),
    });
    expect(dated.expiresAt).toBe(
      new Date(NOW.getTime() + DAY_MS).toISOString(),
    );
    expect((await service.listAll())[0]!.expiresAt).toBe(dated.expiresAt);

    expect(
      (await service.update(env.id, { expiresAt: "never" })).expiresAt,
    ).toBe("never");
    expect(repo.rows[0]!.expiresAt).toBeNull();

    await service.update(env.id, {
      expiresAt: new Date(NOW.getTime() + DAY_MS),
    });
    const kept = await service.update(env.id, { expiresAt: "never" });
    expect(kept.expiresAt).toBe("never");
    expect(repo.rows[0]!.expiresAt).toBeNull();
    expect((await service.listAll())[0]!.expiresAt).toBeNull();
  });

  // TEST_SCENARIO: an endpoint declares its readiness path at create, and the parent sets, changes or removes one by endpoint name later, leaving the others as they were; a name that is no endpoint is refused and nothing changes.
  it("sets readiness paths at create and update", async () => {
    const { service, repo } = setup();
    const env = await service.create(
      vmOwning.id!,
      {
        name: "a",
        endpoints: [
          { name: "app", port: 80, ready: "/healthz" },
          { name: "auth", port: 81 },
        ],
      },
      BY,
    );
    expect(env.endpoints.map((e) => e.ready)).toEqual(["/healthz", undefined]);

    const updated = await service.update(env.id, {
      ready: { app: null, auth: "/realms/x" },
    });
    expect(updated.endpoints.map((e) => e.ready)).toEqual([
      undefined,
      "/realms/x",
    ]);
    expect(repo.rows[0]!.endpoints).toEqual([
      { name: "app", port: 80 },
      { name: "auth", port: 81, ready: "/realms/x" },
    ]);

    await expect(
      service.update(env.id, { ready: { web: "/" } }),
    ).rejects.toThrow(/no endpoint named web/);
    expect(repo.rows[0]!.endpoints[1]!.ready).toBe("/realms/x");
  });

  // TEST_SCENARIO: the parent changes an existing App's idle timeout on its Agent, alone or with the expiry; an idle timeout alone leaves the expiry as it was, one beside readiness paths sets both, one past the maximum is cut, and zero is refused with nothing changed.
  it("changes the idle timeout of an existing App", async () => {
    const { service, agents, repo } = setup();
    const env = await service.create(
      vmOwning.id!,
      {
        name: "a",
        endpoints: [{ name: "app", port: 80 }],
      },
      BY,
    );

    const changed = await service.update(env.id, { idleTimeoutMin: 240 });
    expect(changed.idleTimeoutMin).toBe(240);
    expect(changed.expiresAt).toBe(env.expiresAt);
    expect(repo.rows[0]!.expiresAt!.toISOString()).toBe(env.expiresAt);

    const both = await service.update(env.id, {
      idleTimeoutMin: 10_000,
      expiresAt: new Date(NOW.getTime() + DAY_MS),
    });
    expect(both.idleTimeoutMin).toBe(1440);
    expect(both.expiresAt).toBe(new Date(NOW.getTime() + DAY_MS).toISOString());

    await expect(service.update(env.id, { idleTimeoutMin: 0 })).rejects.toThrow(
      /at least one minute/,
    );
    const withReady = await service.update(env.id, {
      idleTimeoutMin: 30,
      ready: { app: "/healthz" },
    });
    expect(withReady.idleTimeoutMin).toBe(30);
    expect(repo.rows[0]!.endpoints[0]!.ready).toBe("/healthz");
    expect(withReady.expiresAt).toBe(both.expiresAt);

    expect(agents.updated).toEqual([
      { id: env.id, hibernationTimeoutMin: 240 },
      { id: env.id, hibernationTimeoutMin: 1440 },
      { id: env.id, hibernationTimeoutMin: 30 },
    ]);
  });

  // TEST_SCENARIO: the owner renames an App: its record and its Agent take the new name, its address stays, a name another App of the agent uses is refused as a conflict with nothing changed, and the record keeps its name when the Agent cannot take the new one.
  it("renames an App and keeps its address", async () => {
    const { service, agents, repo } = setup();
    const endpoints = [{ name: "app", port: 80 }];
    const env = await service.create(
      vmOwning.id!,
      { name: "a", endpoints },
      BY,
    );
    await service.create(vmOwning.id!, { name: "b", endpoints }, BY);
    const host = repo.rows[0]!.host;

    await service.update(env.id, { name: "c" });
    expect(repo.rows[0]).toMatchObject({ name: "c", host });
    expect(agents.updated).toEqual([
      { id: env.id, name: "dev · c", description: "App c of dev" },
    ]);

    const taken = service.update(env.id, { name: "b" });
    await expect(taken).rejects.toMatchObject({ code: "CONFLICT" });
    expect(repo.rows[0]!.name).toBe("c");
    expect(agents.updated).toHaveLength(1);

    agents.service.update = async () => {
      throw new Error("agent name taken");
    };
    await expect(service.update(env.id, { name: "d" })).rejects.toThrow(
      /agent name taken/,
    );
    expect(repo.rows[0]!.name).toBe("c");
  });

  // TEST_SCENARIO: the owner names the agent's members once, for every App it has or creates later, and adds a person to one App only; the owner's view of each App lists its own members and counts the agent's, so the Share dialog can say who is in through the agent. The agent's own view says only how many people may open each, editors included, never who.
  it("adds people for every App of an agent, or for one", async () => {
    const { service, members } = setup({ editors: ["ed@example.com"] });
    const endpoints = [{ name: "app", port: 80 }];
    const first = await service.create(
      vmOwning.id!,
      { name: "a", endpoints },
      BY,
    );
    await service.create(vmOwning.id!, { name: "b", endpoints }, BY);

    expect(
      await service.setAgentMembers(vmOwning.id!, {
        emails: ["a@example.com", "b@example.com", "a@example.com"],
      }),
    ).toEqual({ emails: ["a@example.com", "b@example.com"], agents: [] });
    expect(await service.agentMembers(vmOwning.id!)).toEqual({
      emails: ["a@example.com", "b@example.com"],
      agents: [],
    });
    const shared = await service.setMembers(first.id, {
      emails: ["c@example.com"],
    });
    expect(shared).toMatchObject({
      members: ["c@example.com"],
      agentMemberCount: 2,
    });
    expect(members.environmentLists.get(first.id)).toEqual(["c@example.com"]);

    const owners = await service.list(vmOwning.id!);
    expect(owners.map((e) => [e.name, e.members, e.agentMemberCount])).toEqual([
      ["a", ["c@example.com"], 2],
      ["b", [], 2],
    ]);
    const agentView = await service.ofAgent(vmOwning.id!);
    expect(agentView.map((e) => [e.name, e.peopleWhoMayOpen])).toEqual([
      ["a", 4],
      ["b", 3],
    ]);
    expect(agentView[0]).not.toHaveProperty("members");
  });

  // TEST_SCENARIO: the Artifacts page lists every App of the owner, across agents, and none of another owner's; one whose Agent is gone is left out.
  it("lists all of the owner's Apps", async () => {
    const other = {
      id: "agent-owning0000000002",
      name: "qa",
      spec: { backend: { type: "vm" } },
    } as unknown as Partial<Agent>;
    const { service, repo } = setup({ agents: [vmOwning, other] });
    const endpoints = [{ name: "app", port: 80 }];
    await service.create(vmOwning.id!, { name: "a", endpoints }, BY);
    await service.create(other.id!, { name: "b", endpoints }, BY);
    repo.rows.push({
      ...repo.rows[0]!,
      agentId: "agent-foreign000000001",
      owner: "someone-else",
    });

    expect((await service.listAll()).map((e) => e.name)).toEqual(["a", "b"]);
  });

  // TEST_SCENARIO: the owner shares only their own App; another owner's is not found.
  it("does not share another owner's App", async () => {
    const { service, repo, members } = setup();
    repo.rows.push({
      agentId: "agent-foreign000000001",
      owningAgentId: vmOwning.id!,
      owner: "someone-else",
      name: "theirs",
      host: "theirs-abcdef",
      endpoints: [],
      expiresAt: NOW,
      createdAt: NOW,
    });

    await expect(
      service.setMembers("agent-foreign000000001", {
        emails: ["x@example.com"],
      }),
    ).rejects.toThrow(/no such App/);
    expect(members.environmentLists.size).toBe(0);
  });

  // TEST_SCENARIO: the parent wakes a sleeping App by its id before it opens the App's link, which reaches only a running machine; an id that names no App of the owner wakes nothing and is not found.
  it("wakes its own App by id", async () => {
    const { service, woken } = setup();
    const env = await service.create(
      vmOwning.id!,
      {
        name: "a",
        endpoints: [{ name: "app", port: 80 }],
      },
      BY,
    );

    await service.wake(env.id);
    expect(woken).toEqual([env.id]);
    await expect(service.wake("agent-nope")).rejects.toMatchObject({
      code: "NOT_FOUND",
      message: "no such App",
    });
    expect(woken).toEqual([env.id]);
  });

  // TEST_SCENARIO: an App its owner disabled stays asleep: a wake is refused with a message that names the App and says it wakes only once it is enabled again.
  it("does not wake a disabled App", async () => {
    const { service, agents, woken } = setup();
    const env = await service.create(
      vmOwning.id!,
      {
        name: "a",
        endpoints: [{ name: "app", port: 80 }],
      },
      BY,
    );
    agents.disabled.add(env.id);

    const wake = service.wake(env.id);
    await expect(wake).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    await expect(wake).rejects.toThrow(
      "a is disabled; it does not wake until it is enabled again",
    );
    expect(woken).toEqual([]);
  });

  // TEST_SCENARIO: another owner's App is not found by its id, whatever is done to it: a delete, an update or a wake.
  it("does not find another owner's App", async () => {
    const { service, repo } = setup();
    repo.rows.push({
      agentId: "agent-foreign000000001",
      owningAgentId: vmOwning.id!,
      owner: "someone-else",
      name: "theirs",
      host: "theirs-abcdef",
      endpoints: [],
      expiresAt: NOW,
      createdAt: NOW,
    });

    for (const refused of [
      service.delete("agent-foreign000000001", BY),
      service.update("agent-foreign000000001", { expiresAt: "never" }),
      service.wake("agent-foreign000000001"),
    ])
      await expect(refused).rejects.toMatchObject({
        code: "NOT_FOUND",
        message: "no such App",
      });
    expect(repo.rows[0]!.expiresAt).toEqual(NOW);
  });
});

describe("refusing what cannot be stored", () => {
  // TEST_SCENARIO: an update that names an App and changes nothing is refused by the update's input before it reaches the service or the database, which would throw on an empty change set.
  it("refuses an update with nothing to change", () => {
    const parsed = environmentUpdateInputSchema.safeParse({ id: "agent-env1" });

    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.message).toMatch(/nothing to change/);
    expect(
      environmentUpdateInputSchema.safeParse({
        id: "agent-env1",
        expiresAt: "never",
      }).success,
    ).toBe(true);
  });

  // TEST_SCENARIO: an expiry that is not an ISO date-time or "never" is refused by the input, and a date that is not one is refused by the clamp, so an Invalid Date never reaches the database or a response.
  it("refuses an expiry that is not a date", () => {
    expect(environmentExpirySchema.safeParse("soon").success).toBe(false);
    expect(environmentExpirySchema.safeParse("48h").success).toBe(false);
    expect(environmentExpirySchema.safeParse("never").success).toBe(true);
    expect(environmentExpirySchema.safeParse(NOW.toISOString()).success).toBe(
      true,
    );
    expect(clampExpiry("never", NOW, 30)).toBeNull();
    expect(clampExpiry(new Date(Number.NaN), NOW, 30)).toEqual({
      error: "the expiry is not a date",
    });
  });
});

describe("App idle timeouts", () => {
  // TEST_SCENARIO: the idle timeout is the install's default for Apps when none is asked for, at most the install's maximum, and never zero or less as a number; "never" is zero, which the maximum does not cut.
  it("defaults, caps and refuses zero", () => {
    expect(clampIdleTimeout(undefined, 60, 1440)).toBe(60);
    expect(clampIdleTimeout(90, 60, 1440)).toBe(90);
    expect(clampIdleTimeout("never", 60, 1440)).toBe(0);
    expect(clampIdleTimeout(1441, 60, 1440)).toBe(1440);
    for (const zero of [0, -1])
      expect(clampIdleTimeout(zero, 60, 1440)).toEqual({
        error: expect.stringMatching(/at least one minute/),
      });
  });
});

describe("listing agents", () => {
  // TEST_SCENARIO: an App is never listed as an agent, on any surface that lists agents — the app, the CLI and an API key's agent picker all list through the same rule — and a key bound to some agents lists only those.
  it("leaves Apps out of the agents a caller lists", () => {
    const agents = [
      { id: "agent-a", spec: {} },
      { id: "agent-b", spec: {} },
      { id: "agent-env", spec: { environmentOf: "agent-a" } },
    ] as unknown as Agent[];

    expect(listedAgents(agents, "*").map((a) => a.id)).toEqual([
      "agent-a",
      "agent-b",
    ]);
    expect(
      listedAgents(agents, ["agent-b", "agent-env"]).map((a) => a.id),
    ).toEqual(["agent-b"]);
  });
});

describe("App addresses", () => {
  // TEST_SCENARIO: the longest endpoint name, a hyphen and the host label fit a DNS label of 63 characters, however long the App's name; trailing hyphens of a cut name are dropped.
  it("keeps every address within one DNS label", () => {
    const host = environmentHost("x".repeat(24), "abcdef");
    expect(`${"e".repeat(12)}-${host}`.length).toBeLessThanOrEqual(
      HOST_LABEL_MAX,
    );
    expect(environmentHost("pr-42", "abcdef")).toBe("pr-42-abcdef");
  });

  // TEST_SCENARIO: an install without an environments domain has no URL, and its Apps no addresses.
  it("has no address without an environments URL", () => {
    expect(endpointUrl(null, "app", "pr-42-abcdef")).toBeNull();
    expect(
      endpointUrl("http://{host}.env.localhost:4444", "app", "pr-42-abcdef"),
    ).toBe("http://app-pr-42-abcdef.env.localhost:4444");
  });

  // TEST_SCENARIO: an expiry is in the future and at most the maximum ahead.
  it("bounds the expiry", () => {
    expect(clampExpiry(new Date(NOW.getTime() - 1), NOW, 30)).toEqual({
      error: "the expiry must be in the future",
    });
    expect(clampExpiry(new Date(NOW.getTime() + DAY_MS), NOW, 30)).toEqual(
      new Date(NOW.getTime() + DAY_MS),
    );
  });
});

describe("agents on an App's lists", () => {
  // TEST_SCENARIO: the owner adds another user's QA agent by its id in an App's Share dialog. The list then shows the agent by name and whose it is, with when it last opened the App, and the agent's own view still says only how many people may open it, never which agents.
  it("adds an agent of any owner by id and shows it by name and owner", async () => {
    const { service, members } = setup();
    const env = await service.create(
      vmOwning.id!,
      {
        name: "a",
        endpoints: [{ name: "app", port: 80 }],
      },
      BY,
    );
    await members.repo.recordVisit(env.id, "agent-qa00000000000001", NOW);

    const view = await service.setMembers(env.id, {
      emails: [],
      agentIds: [" agent-qa00000000000001 ", "agent-qa00000000000001"],
    });
    expect(view.memberAgents).toEqual([
      {
        agentId: "agent-qa00000000000001",
        name: "qa",
        ownerName: "Bob",
        lastOpenedAt: NOW.toISOString(),
      },
    ]);
    expect(members.environmentAgentLists.get(env.id)).toEqual([
      "agent-qa00000000000001",
    ]);
  });

  // TEST_SCENARIO: the owner types an id that names no agent, or names an App. Nothing is saved, people included, and the refusal names the id, so a list never holds an entry that opens nothing.
  it("refuses an id that is not an agent that can open an App", async () => {
    const { service, members } = setup();
    const env = await service.create(
      vmOwning.id!,
      {
        name: "a",
        endpoints: [{ name: "app", port: 80 }],
      },
      BY,
    );
    for (const id of ["agent-missing00000001", "agent-env0000000000099"])
      await expect(
        service.setMembers(env.id, {
          emails: ["p@example.com"],
          agentIds: [id],
        }),
      ).rejects.toThrow(`${id} is not an agent that can open an App`);
    expect(members.environmentLists.get(env.id)).toBeUndefined();
    expect(await service.lookupAgent("agent-env0000000000099")).toEqual({
      found: false,
    });
    expect(await service.lookupAgent("agent-qa00000000000001")).toEqual({
      found: true,
      agentId: "agent-qa00000000000001",
      name: "qa",
      ownerName: "Bob",
    });
  });

  // TEST_SCENARIO: no list names a Restricted Agent, which opens no App it did not start; the whole save is refused and nothing is stored.
  it("refuses a Restricted Agent on a list", async () => {
    const { service, members } = setup();
    await expect(
      service.setAgentMembers(vmOwning.id!, {
        emails: [],
        agentIds: ["agent-vault00000000001"],
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(members.agentAgentLists.get(vmOwning.id!)).toBeUndefined();
  });

  // TEST_SCENARIO: a Restricted Agent's Apps are shown in its browser panel alone, to the people who share the Agent itself. A name on a list would promise a way in that the gate refuses, so no name is saved; an empty save still goes through, which clears a list.
  it("names nobody on a Restricted Agent's lists", async () => {
    const { service, members } = setup({ restricted: true });
    await expect(
      service.setAgentMembers(vmOwning.id!, { emails: ["a@example.com"] }),
    ).rejects.toThrow(/editors of the agent/);
    expect(members.agentLists.get(vmOwning.id!)).toBeUndefined();
    await expect(
      service.setAgentMembers(vmOwning.id!, { emails: [] }),
    ).resolves.toBeDefined();
  });

  // TEST_SCENARIO: a Restricted Agent's App shows only in the Agent's browser panel, which its editors open too, so an editor sees the App in the Agent's list, to look at and with nobody's names on it; an editor of an Agent without the mark sees none, as before.
  it("lists a Restricted Agent's Apps for its editor, to look at", async () => {
    const endpoints = [{ name: "app", port: 4444 }];
    for (const restricted of [true, false]) {
      const owner = setup({ restricted });
      await owner.service.create(vmOwning.id!, { name: "a", endpoints }, BY);
      const editor = setup({
        restricted,
        as: { owner: "editor-sub", repo: owner.repo, agents: owner.agents },
      });

      const listed = await editor.service.list(vmOwning.id!);

      expect(
        listed.map((app) => [app.name, app.panelOnly, app.viewOnly]),
      ).toEqual(restricted ? [["a", true, true]] : []);
      expect((await owner.service.list(vmOwning.id!))[0]?.viewOnly).toBe(
        undefined,
      );
    }
  });

  // TEST_SCENARIO: a link sends a person to an Agent's chat with an App page to open in the Agent's browser panel. The link comes from outside, and that browser holds the Agent's sign-ins, so the platform takes only a web address on one of that Agent's own Apps, writes it anew without a name and password, and takes nothing for an Agent whose Apps open in a person's own browser.
  it("opens the panel only on a page of the Restricted Agent's own App", async () => {
    const endpoints = [{ name: "app", port: 4444 }];
    const { service } = setup({ restricted: true });
    const made = await service.create(
      vmOwning.id!,
      { name: "a", endpoints },
      BY,
    );
    const app = new URL(made.endpoints[0]!.url!);
    const target = (address: string) =>
      service.panelTarget(vmOwning.id!, address).then((t) => t.url);

    expect(await target(`${app.origin}/board?tab=2#top`)).toBe(
      `${app.origin}/board?tab=2#top`,
    );
    expect(await target(`${app.protocol}//u:p@${app.host}/x`)).toBe(
      `${app.origin}/x`,
    );
    for (const address of [
      "https://evil.test/",
      `${app.origin}.evil.test/`,
      `blob:${app.origin}/x`,
      "javascript:alert(1)",
      "/board",
    ])
      expect([address, await target(address)]).toEqual([address, null]);

    const ordinary = setup();
    const open = await ordinary.service.create(
      vmOwning.id!,
      { name: "a", endpoints },
      BY,
    );
    expect(
      (
        await ordinary.service.panelTarget(
          vmOwning.id!,
          open.endpoints[0]!.url!,
        )
      ).url,
    ).toBeNull();
  });

  // TEST_SCENARIO: an older client saves only people. The agents already on the list stay, since an omitted agent list is not an empty one.
  it("keeps the agents when a save names only people", async () => {
    const { service, members } = setup();
    await service.setAgentMembers(vmOwning.id!, {
      emails: [],
      agentIds: ["agent-qa00000000000001"],
    });
    const after = await service.setAgentMembers(vmOwning.id!, {
      emails: ["a@example.com"],
    });
    expect(after.agents.map((a) => a.agentId)).toEqual([
      "agent-qa00000000000001",
    ]);
    expect(members.agentAgentLists.get(vmOwning.id!)).toEqual([
      "agent-qa00000000000001",
    ]);
  });
});
