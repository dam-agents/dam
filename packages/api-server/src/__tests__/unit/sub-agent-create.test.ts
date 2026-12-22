// TEST_OVERVIEW: making a sub-agent, through the Agents service: the create takes a closed list of fields; the parent is recorded before the sub-agent exists and the limit is counted with it; a new sub-agent starts with one provider and the platform's Connection only because its parent holds them, with its parent's scopes and restrictions, and with nothing of the owner's create input; every refusal leaves nothing behind; a sub-agent never stays without its parent record or its parent; it starts on its parent's tool approval, or is not made; deleting a parent deletes its sub-agents in its own account and nothing else; and nothing a sub-agent launches, such as an Environment, gets a machine. An Environment is made the same way: recorded under its parent before it exists, counted in the same limit, refused for a parent that holds none, and holding only the connections named that its parent holds, each as its parent holds it.
import { TRPCError } from "@trpc/server";
import {
  platformOwnScope,
  agentCreateInputSchema,
  subAgentCreateInputSchema,
  type Agent,
  type AgentCreateInput,
  type GrantScope,
} from "api-server-api";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../core/security-log.js", () => ({ securityLog: vi.fn() }));

import {
  memoryParents,
  stubAgentsService,
  unused,
  type AgentsDeps,
} from "../helpers/agents-service-stub.js";
import { parseInfraAgent } from "../../modules/agents/infrastructure/agent-mappers.js";
import { DEFAULT_TEMPLATE_ID } from "../../modules/templates/index.js";
import type { HeldProvider } from "../../modules/agents/domain/sub-agent-provider.js";

const ADA = "ada";
const PLATFORM = "conn-platform";
const ANTHROPIC: HeldProvider = {
  connectionId: "conn-anthropic",
  type: "anthropic",
  harnesses: ["claude-code"],
};
const OPENAI: HeldProvider = {
  connectionId: "conn-openai",
  type: "openai",
  harnesses: ["codex"],
};
const OWN: GrantScope = platformOwnScope();

interface Stored {
  owner: string;
  templateId?: string;
  spec?: Record<string, unknown>;
  annotations?: Record<string, string>;
}

/* UNIT_BOUNDARY_DESCRIPTION: an account with its Agents, its table of parents and what the parent holds, behind the real Agents service. `agents` and `parents` are the stored state a test reads back. */
function world(
  opts: {
    agents?: Record<string, Stored>;
    parents?: Record<string, string>;
    held?: { connectionIds: string[]; providers: HeldProvider[] };
    max?: number;
    createFails?: boolean;
    grantsFail?: boolean;
    toolApprovalFails?: boolean;
    defaultProviders?: string[];
  } = {},
) {
  const agents = new Map<string, Stored>(
    Object.entries(
      opts.agents ?? {
        builder: { owner: ADA, spec: { harness: "claude-code" } },
      },
    ),
  );
  const infra = (id: string, stored: Stored) =>
    parseInfraAgent({
      metadata: {
        name: id,
        labels: {
          "agent-platform.ai/owner": stored.owner,
          ...(stored.templateId && {
            "agent-platform.ai/template": stored.templateId,
          }),
        },
        ...(stored.annotations && { annotations: stored.annotations }),
      },
      spec: {
        name: id,
        image: "example.com/agent:latest",
        ...stored.spec,
      },
    });
  const read = async (id: string, owner?: string) => {
    const stored = agents.get(id);
    return stored && (owner === undefined || stored.owner === owner)
      ? infra(id, stored)
      : null;
  };
  const parents = memoryParents(opts.parents);
  const applied = vi.fn(
    async (
      _agentId: string,
      _sel: { connectionIds: string[]; scopes?: Map<string, GrantScope> },
    ) => {
      if (opts.grantsFail) throw new Error("the grants were not written");
    },
  );
  const seededPreset = vi.fn(async () => {});
  const copiedToolApproval = vi.fn(async (_from: string, _to: string) => {
    if (opts.toolApprovalFails) throw new Error("the row was not written");
  });
  const stub = stubAgentsService(() => ({}), {
    owner: ADA,
    actor: ADA,
    defaultHarness: "claude-code",
    subAgentsMax: opts.max ?? 10,
    parents,
    readTemplateSpec: async (id) =>
      id === DEFAULT_TEMPLATE_ID || id === "kit-template"
        ? { spec: { image: "example.com/agent:latest" } as never }
        : null,
    repo: unused<AgentsDeps["repo"]>({
      list: async (owner) =>
        [...agents]
          .filter(([, stored]) => owner === undefined || stored.owner === owner)
          .map(([id, stored]) => infra(id, stored)),
      get: read,
      getLive: read,
      create: async (spec, owner, id, _templateId, annotations) => {
        if (opts.createFails) throw new Error("the cluster refused the Agent");
        agents.set(id, { owner, spec, annotations });
        return infra(id, { owner, spec, annotations });
      },
      delete: async (id) => agents.delete(id),
    }),
    presetSeeder: { seed: seededPreset },
    copyToolApproval: copiedToolApproval,
    grantProvisioner: {
      resolveSpecGrants: async (sel) => ({
        grantedConnectionIds: sel.connectionIds,
      }),
      defaultProviders: async () => ({
        ids: opts.defaultProviders ?? [],
        source: "harness" as const,
      }),
      applyAfterCreate: applied,
      grantBeforeCreate: async (agentId, sel) => ({
        grantedConnectionIds: sel.connectionIds,
        derivedCredentials: sel.connectionIds
          .filter((id) => sel.scopes?.has(id))
          .map((connectionId) => ({ connectionId, key: agentId })),
        heldThroughParent: null,
      }),
      ungrantBeforeCreate: async () => {},
      inherited: async (_parent, ids) =>
        new Map(
          ids.map((id): [string, GrantScope] => [
            id,
            id === PLATFORM ? OWN : platformOwnScope(),
          ]),
        ),
      platformConnection: async () => PLATFORM,
      accounts: async () => [],
      providerHarnesses: async () => new Map(),
      heldBy: async () =>
        opts.held ?? {
          connectionIds: [ANTHROPIC.connectionId, PLATFORM],
          providers: [ANTHROPIC],
        },
    },
  });
  return {
    ...stub,
    stored: agents,
    parents,
    applied,
    seededPreset,
    copiedToolApproval,
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: the shared create, watched and answered without running, for tests that read exactly what a sub-agent's create passes to it. */
function watchingCreate(w: ReturnType<typeof world>) {
  const rowAtCreate: (string | undefined)[] = [];
  const create = vi
    .spyOn(w.agents, "create")
    .mockImplementation(async (input: AgentCreateInput) => {
      rowAtCreate.push(w.parents.rows.get(input.id!));
      w.stored.set(input.id!, { owner: ADA });
      return { id: input.id, name: input.name } as Agent;
    });
  return { create, rowAtCreate };
}

const tester = { parentId: "builder", name: "tester" };

describe("the fields a sub-agent's create takes", () => {
  // TEST_SCENARIO: the closed list is these six names. A field added to the schema must be added here on purpose.
  it("is a closed list", () => {
    expect(Object.keys(subAgentCreateInputSchema.shape).sort()).toEqual([
      "avatar",
      "description",
      "harness",
      "model",
      "name",
      "parentId",
    ]);
  });

  // TEST_SCENARIO: an Agent sends each field the owner's create takes and a sub-agent's does not: environment variables, a network preset, Connections, an image, a disk, and every other one. Each is refused, not ignored.
  it("refuses every other field of the owner's create", () => {
    const allowed = new Set(Object.keys(subAgentCreateInputSchema.shape));
    const others = Object.keys(agentCreateInputSchema.shape).filter(
      (key) => !allowed.has(key),
    );
    expect(others).toEqual(
      expect.arrayContaining(["env", "egressPreset", "connectionIds", "image"]),
    );
    for (const key of others)
      expect(
        subAgentCreateInputSchema.safeParse({ ...tester, [key]: "x" }).success,
        key,
      ).toBe(false);
    expect(
      subAgentCreateInputSchema.safeParse({ ...tester, parentAgentId: "x" })
        .success,
    ).toBe(false);
  });
});

describe("what a new sub-agent starts with", () => {
  // TEST_SCENARIO: builder holds a provider and the platform's Connection. tester is made with its name, its parent's harness, that provider, the platform's Connection, no network rule, and nothing else. Its parent is on record before the Agent is written.
  it("is its maker's fields, one provider and the platform Connection its parent holds, and nothing else", async () => {
    const w = world();
    const { create, rowAtCreate } = watchingCreate(w);

    const made = await w.agents.createSubAgent(tester);

    expect(made.ok).toBe(true);
    expect(create).toHaveBeenCalledTimes(1);
    const input = create.mock.calls[0]![0];
    expect(input).toStrictEqual({
      id: input.id,
      name: "tester",
      harness: "claude-code",
      providerConnectionId: ANTHROPIC.connectionId,
      connectionIds: [ANTHROPIC.connectionId, PLATFORM],
      noDefaultProvider: true,
      egressPreset: "none",
      parentAgentId: "builder",
    });
    expect(rowAtCreate).toEqual(["builder"]);
    expect(w.parents.rows.get(input.id!)).toBe("builder");
  });

  // TEST_SCENARIO: the owner took the platform's Connection from builder. A sub-agent made under it, by anyone, does not get that Connection.
  it("holds the platform Connection only when its parent does", async () => {
    const w = world({
      held: {
        connectionIds: [ANTHROPIC.connectionId],
        providers: [ANTHROPIC],
      },
    });
    const { create } = watchingCreate(w);

    await w.agents.createSubAgent(tester);

    expect(create.mock.calls[0]![0].connectionIds).toEqual([
      ANTHROPIC.connectionId,
    ]);
  });

  // TEST_SCENARIO: builder runs on a kit's own template and holds no model provider. tester runs on that template, and holds no provider: it is never given one of the owner's that its parent does not hold.
  it("runs on its parent's template, and holds no provider when its parent holds none", async () => {
    const w = world({
      agents: { builder: { owner: ADA, templateId: "kit-template" } },
      held: { connectionIds: [PLATFORM], providers: [] },
    });
    const { create } = watchingCreate(w);

    await w.agents.createSubAgent(tester);

    const input = create.mock.calls[0]![0];
    expect(input).toStrictEqual({
      id: input.id,
      name: "tester",
      templateId: "kit-template",
      connectionIds: [PLATFORM],
      noDefaultProvider: true,
      egressPreset: "none",
      parentAgentId: "builder",
    });
  });

  // TEST_SCENARIO: the maker names a harness, a model, a description and an avatar. They are passed on, and the provider is the one of the parent's that runs that harness.
  it("takes the harness, model, description and avatar its maker names", async () => {
    const w = world({
      held: {
        connectionIds: [ANTHROPIC.connectionId, OPENAI.connectionId],
        providers: [ANTHROPIC, OPENAI],
      },
    });
    const { create } = watchingCreate(w);

    await w.agents.createSubAgent({
      ...tester,
      harness: "codex",
      model: "openai/gpt-test",
      description: "runs the tests",
      avatar: "shield",
    });

    expect(create.mock.calls[0]![0]).toMatchObject({
      harness: "codex",
      model: "openai/gpt-test",
      description: "runs the tests",
      avatar: "shield",
      providerConnectionId: OPENAI.connectionId,
      connectionIds: [OPENAI.connectionId],
    });
  });

  // TEST_SCENARIO: the whole create runs. The Agent written has no launch link and is no Environment, names a Connection only by address, and carries web search control because its parent does. Its grants are written after it exists with the scopes its parent holds them with, and its network starts with no rule.
  it("carries its parent's restrictions and scopes, and no launch link", async () => {
    const w = world({
      agents: {
        builder: {
          owner: ADA,
          spec: { harness: "claude-code", webSearchControl: true },
        },
      },
    });

    const made = await w.agents.createSubAgent(tester);

    if (!made.ok) throw new Error("expected a sub-agent");
    const spec = w.stored.get(made.value.id)!.spec!;
    expect(spec).not.toHaveProperty("linkFrom");
    expect(spec).not.toHaveProperty("environmentOf");
    expect(spec).toMatchObject({
      harness: "claude-code",
      requireConnectionAddress: true,
      webSearchControl: true,
    });
    expect(w.applied).toHaveBeenCalledExactlyOnceWith(
      made.value.id,
      expect.objectContaining({
        connectionIds: [ANTHROPIC.connectionId, PLATFORM],
        scopes: new Map([
          [ANTHROPIC.connectionId, OWN],
          [PLATFORM, OWN],
        ]),
      }),
    );
    expect(w.applied.mock.calls[0]![1]).not.toHaveProperty("asOwner");
    expect(w.seededPreset).toHaveBeenCalledExactlyOnceWith(
      made.value.id,
      "none",
      ADA,
    );
    expect(w.parents.rows.get(made.value.id)).toBe("builder");
  });
});

describe("a sub-agent that is not made", () => {
  // TEST_SCENARIO: each refusal, as one row: the world, the answer, and that neither a parent record nor an Agent was written.
  it.each([
    [
      "the parent is in another account",
      { agents: { builder: { owner: "kim" } } },
      { type: "ParentNotFound" },
    ],
    ["the parent is not there", { agents: {} }, { type: "ParentNotFound" }],
    [
      "the parent is an Environment",
      {
        agents: { builder: { owner: ADA, spec: { environmentOf: "scratch" } } },
      },
      { type: "ParentHoldsNone", why: "environment" },
    ],
    [
      "the parent's machine link comes from another Agent",
      { agents: { builder: { owner: ADA, spec: { linkFrom: "scratch" } } } },
      { type: "ParentHoldsNone", why: "subAgent" },
    ],
    [
      "the parent is itself a sub-agent",
      {
        agents: { builder: { owner: ADA }, root: { owner: ADA } },
        parents: { builder: "root" },
      },
      { type: "ParentHoldsNone", why: "subAgent" },
    ],
    [
      "none of the parent's providers runs the harness",
      { held: { connectionIds: [OPENAI.connectionId], providers: [OPENAI] } },
      { type: "NoProvider", harness: "claude-code" },
    ],
    [
      "the parent already holds as many as the install allows",
      {
        agents: {
          builder: { owner: ADA, spec: { harness: "claude-code" } },
          one: { owner: ADA },
          two: { owner: ADA },
        },
        parents: { one: "builder", two: "builder" },
        max: 2,
      },
      { type: "TooMany", limit: 2 },
    ],
  ] as const)("is refused when %s", async (_what, setup, error) => {
    const w = world(setup as Parameters<typeof world>[0]);
    const { create } = watchingCreate(w);
    const before = new Map(w.parents.rows);

    expect(await w.agents.createSubAgent(tester)).toEqual({ ok: false, error });

    expect(create).not.toHaveBeenCalled();
    expect(w.parents.rows).toEqual(before);
  });

  // TEST_SCENARIO: the account already has an Agent called tester. The create is refused before anything is recorded.
  it("is refused for a name the account already uses, with nothing recorded", async () => {
    const w = world({
      agents: {
        builder: { owner: ADA, spec: { harness: "claude-code" } },
        other: { owner: ADA, spec: { name: "tester" } },
      },
    });

    await expect(w.agents.createSubAgent(tester)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(w.parents.rows.size).toBe(0);
  });
});

describe("a sub-agent and its parent record", () => {
  // TEST_SCENARIO: the create fails before the Agent is written. The parent record goes with it, so the failed try does not count against the limit.
  it("leaves no record when the create left no Agent", async () => {
    const w = world({ createFails: true });

    await expect(w.agents.createSubAgent(tester)).rejects.toThrow(
      "the cluster refused the Agent",
    );
    expect(w.parents.rows.size).toBe(0);
  });

  // TEST_SCENARIO: the create fails after the Agent was written, on its grants. The record stays, so the Agent is still its parent's sub-agent, which the parent or the owner deletes, and never an Agent of the account that an Agent made.
  it("keeps the record when the failed create left the Agent", async () => {
    const w = world({ grantsFail: true });

    await expect(w.agents.createSubAgent(tester)).rejects.toThrow(
      "the grants were not written",
    );
    const [[id, parent]] = [...w.parents.rows];
    expect(parent).toBe("builder");
    expect(w.stored.has(id!)).toBe(true);
  });

  // TEST_SCENARIO: something removes the record while the Agent is being made. The new Agent would be an Agent of the account, so it is deleted and the create fails.
  it("deletes the new Agent when its record is gone once it exists", async () => {
    const w = world();
    vi.spyOn(w.agents, "create").mockImplementation(
      async (input: AgentCreateInput) => {
        w.stored.set(input.id!, { owner: ADA });
        w.parents.rows.delete(input.id!);
        return { id: input.id, name: input.name } as Agent;
      },
    );

    await expect(w.agents.createSubAgent(tester)).rejects.toBeInstanceOf(
      TRPCError,
    );
    expect([...w.stored.keys()]).toEqual(["builder"]);
  });
});

describe("a sub-agent's tool approval", () => {
  // TEST_SCENARIO: the new sub-agent gets its parent's own tool approval, copied from the parent to it and no other Agent, once the Agent exists.
  it("is copied from its parent", async () => {
    const w = world();
    const made = await w.agents.createSubAgent(tester);

    expect(made.ok).toBe(true);
    const id = made.ok ? made.value.id : "";
    expect(w.copiedToolApproval).toHaveBeenCalledExactlyOnceWith("builder", id);
    expect(w.stored.has(id)).toBe(true);
  });

  // TEST_SCENARIO: a copy that fails would leave a sub-agent that asks less than its parent, so the new Agent is deleted and the create fails.
  it("that cannot be copied leaves no sub-agent", async () => {
    const w = world({ toolApprovalFails: true });

    await expect(w.agents.createSubAgent(tester)).rejects.toBeInstanceOf(
      TRPCError,
    );
    expect([...w.stored.keys()]).toEqual(["builder"]);
  });
});

describe("a parent deleted while its sub-agent is made", () => {
  // TEST_SCENARIO: Ada deletes builder after the create read it and before its record is written, so the delete found no sub-agent to take with it. The record would name a parent that is gone: it is forgotten again, and nothing is made.
  it("is refused when the parent goes before the record is written", async () => {
    const w = world();
    const { create } = watchingCreate(w);
    const record = w.parents.record;
    w.parents.record = async (...args) => {
      w.stored.delete("builder");
      return record(...args);
    };

    expect(await w.agents.createSubAgent(tester)).toEqual({
      ok: false,
      error: { type: "ParentNotFound" },
    });
    expect(create).not.toHaveBeenCalled();
    expect(w.parents.rows.size).toBe(0);
  });

  // TEST_SCENARIO: Ada deletes builder while the Agent is being written. The new Agent would be an Agent of the account that an Agent made, with no parent to count: it is deleted and the create fails.
  it("deletes the new Agent when the parent went while it was written", async () => {
    const w = world();
    vi.spyOn(w.agents, "create").mockImplementation(
      async (input: AgentCreateInput) => {
        w.stored.set(input.id!, { owner: ADA });
        w.stored.delete("builder");
        return { id: input.id, name: input.name } as Agent;
      },
    );

    await expect(w.agents.createSubAgent(tester)).rejects.toBeInstanceOf(
      TRPCError,
    );
    expect(w.stored.size).toBe(0);
  });
});

describe("deleting a parent", () => {
  // TEST_SCENARIO: Ada deletes builder, which holds tester and checker. Both go first, each through the same delete, and then builder; their records are forgotten.
  it("deletes its sub-agents first", async () => {
    const w = world({
      agents: {
        builder: { owner: ADA },
        tester: { owner: ADA },
        checker: { owner: ADA },
        scratch: { owner: ADA },
      },
      parents: { tester: "builder", checker: "builder" },
    });

    await w.agents.delete("builder");

    expect([...w.stored.keys()]).toEqual(["scratch"]);
  });

  // TEST_SCENARIO: a stored row, which no service writes, names Ada's builder as the parent of kims-sub in Kim's account. Deleting builder deletes nothing of Kim's.
  it("deletes no Agent of another account that a wrong row names", async () => {
    const w = world({
      agents: {
        builder: { owner: ADA },
        "kims-sub": { owner: "kim" },
      },
      parents: { "kims-sub": "builder" },
    });

    await w.agents.delete("builder");

    expect([...w.stored.keys()]).toEqual(["kims-sub"]);
  });
});

describe("a child of a Restricted Agent", () => {
  const RESTRICTED = { "agent-platform.ai/restricted": "true" };
  const restrictedBuilder = () =>
    world({
      agents: {
        builder: {
          owner: ADA,
          spec: { harness: "claude-code" },
          annotations: RESTRICTED,
        },
      },
    });

  // TEST_SCENARIO: builder is a Restricted Agent and makes a sub-agent, whose create names no mark: it cannot, its fields are a closed list. The sub-agent carries the mark, as an Agent a person made restricted does.
  it("is a sub-agent that carries the mark", async () => {
    const w = restrictedBuilder();

    const made = await w.agents.createSubAgent(tester);

    if (!made.ok) throw new Error("expected a sub-agent");
    expect(made.value.restricted).toBe(true);
    expect(w.stored.get(made.value.id)!.annotations).toMatchObject(RESTRICTED);
  });

  // TEST_SCENARIO: builder is a Restricted Agent and makes an App. The App carries the mark.
  it("is an App that carries the mark", async () => {
    const w = restrictedBuilder();

    const made = await w.agents.createEnvironment(pr42);

    if (!made.ok) throw new Error("expected an App");
    expect(made.value.restricted).toBe(true);
  });

  // TEST_SCENARIO: a create under a Restricted Agent that says restricted: false still makes a restricted child: the mark is inherited, not chosen.
  it("cannot be made unrestricted", async () => {
    const w = restrictedBuilder();

    const made = await w.agents.create({
      name: "child",
      restricted: false,
      parentAgentId: "builder",
    });

    expect(made.restricted).toBe(true);
  });

  // TEST_SCENARIO: a create under an unrestricted builder that says restricted: true is refused: that builder holds the parent's role on its child, and would read what a Restricted Agent holds.
  it("is never marked under a parent that is not", async () => {
    const w = world({
      agents: { builder: { owner: ADA, spec: { harness: "claude-code" } } },
    });

    await expect(
      w.agents.create({
        name: "child",
        restricted: true,
        parentAgentId: "builder",
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  // TEST_SCENARIO: an unrestricted builder makes a sub-agent and an App; neither carries the mark.
  it("is not marked when its parent is not", async () => {
    const w = world();

    const sub = await w.agents.createSubAgent(tester);
    const app = await w.agents.createEnvironment(pr42);

    if (!sub.ok || !app.ok) throw new Error("expected both");
    expect(sub.value.restricted).toBe(false);
    expect(app.value.restricted).toBe(false);
  });
});

describe("a launch by a sub-agent", () => {
  // TEST_SCENARIO: tester is a sub-agent of builder. It launches a child that records tester as the Agent that launched it and takes its machine link from it, as an Environment's create does. The launch is refused before any Agent is written, and the same launch by builder, which has no parent, goes through.
  it("is refused, since sub-agents are one level deep", async () => {
    const w = world({
      agents: {
        builder: { owner: ADA, spec: { harness: "claude-code" } },
        tester: { owner: ADA },
      },
      parents: { tester: "builder" },
    });
    const launchBy = (launcher: string): AgentCreateInput => ({
      name: `child-of-${launcher}`,
      linkFrom: launcher,
    });

    await expect(w.agents.create(launchBy("tester"))).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect([...w.stored.keys()]).toEqual(["builder", "tester"]);

    await w.agents.create(launchBy("builder"));
    expect(w.stored.size).toBe(3);
  });
});

const pr42 = {
  parentId: "builder",
  name: "builder · pr-42",
  description: "Environment pr-42 of builder",
  hibernationTimeoutMin: 60,
  connectionIds: [] as string[],
};

describe("what a new Environment starts with", () => {
  // TEST_SCENARIO: builder makes an Environment with one of its connections and a disk size. Its parent is on record, under the one limit of sub-agents, before the Agent is written, and the create is a machine only builder links into, with that connection alone, no default provider and no network rule.
  it("is recorded under its parent first, with the connections named and nothing else", async () => {
    const w = world({ max: 7 });
    const record = vi.spyOn(w.parents, "record");
    const { create, rowAtCreate } = watchingCreate(w);

    const made = await w.agents.createEnvironment({
      ...pr42,
      storage: "40Gi" as never,
      connectionIds: [ANTHROPIC.connectionId],
    });

    expect(made.ok).toBe(true);
    const input = create.mock.calls[0]![0];
    expect(input).toStrictEqual({
      id: input.id,
      name: "builder · pr-42",
      description: "Environment pr-42 of builder",
      environmentOf: "builder",
      linkFrom: "builder",
      requireConnectionAddress: true,
      hibernationTimeoutMin: 60,
      storage: "40Gi",
      connectionIds: [ANTHROPIC.connectionId],
      noDefaultProvider: true,
      egressPreset: "none",
      parentAgentId: "builder",
    });
    expect(record).toHaveBeenCalledExactlyOnceWith(input.id, "builder", 7);
    expect(rowAtCreate).toEqual(["builder"]);
  });

  // TEST_SCENARIO: an Environment made with no connection names none in its create, so it is given none of its parent's, not even the platform's Connection its parent holds.
  it("names no connection when it is given none", async () => {
    const w = world();
    const { create } = watchingCreate(w);

    await w.agents.createEnvironment(pr42);

    expect(create.mock.calls[0]![0]).not.toHaveProperty("connectionIds");
  });

  // TEST_SCENARIO: builder holds a model provider and the platform's Connection, and the owner's connections would give a new agent that provider by default. The whole create of an App that names no connection runs, and the App is granted neither: no provider, no platform Connection, nothing, and its network starts with no rule.
  it("is given none of its parent's connections, not even its model provider", async () => {
    const w = world({ defaultProviders: [ANTHROPIC.connectionId] });

    const made = await w.agents.createEnvironment(pr42);

    if (!made.ok) throw new Error("expected an App");
    const granted = w.applied.mock.calls.flatMap(
      ([, sel]) => sel.connectionIds,
    );
    expect(granted).toEqual([]);
    expect(w.seededPreset).toHaveBeenCalledExactlyOnceWith(
      made.value.id,
      "none",
      ADA,
    );
  });

  // TEST_SCENARIO: the whole create runs. The Agent written is an Environment that only builder links into, and its one connection is granted after it exists with the scope its parent holds it with, as for any sub-agent; its network starts with no rule.
  it("holds each connection as its parent holds it", async () => {
    const w = world({ held: { connectionIds: ["conn-notes"], providers: [] } });

    const made = await w.agents.createEnvironment({
      ...pr42,
      connectionIds: ["conn-notes"],
    });

    if (!made.ok) throw new Error("expected an Environment");
    expect(w.stored.get(made.value.id)!.spec).toMatchObject({
      environmentOf: "builder",
      linkFrom: "builder",
    });
    expect(w.applied).toHaveBeenCalledExactlyOnceWith(
      made.value.id,
      expect.objectContaining({
        connectionIds: ["conn-notes"],
        scopes: new Map([["conn-notes", OWN]]),
      }),
    );
    expect(w.seededPreset).toHaveBeenCalledExactlyOnceWith(
      made.value.id,
      "none",
      ADA,
    );
    expect(w.parents.rows.get(made.value.id)).toBe("builder");
  });
});

describe("an Environment that is not made", () => {
  // TEST_SCENARIO: each refusal, as one row: the world, the connections asked for, the answer, and that neither a parent record nor an Agent was written. A sub-agent, an Agent another Agent links into and an Environment hold no Environment, a connection the parent does not hold is refused before anything is recorded, and the limit counts sub-agents and Environments together.
  it.each([
    [
      "the parent is in another account",
      { agents: { builder: { owner: "kim" } } },
      [],
      { type: "ParentNotFound" },
    ],
    ["the parent is not there", { agents: {} }, [], { type: "ParentNotFound" }],
    [
      "the parent is an Environment",
      {
        agents: { builder: { owner: ADA, spec: { environmentOf: "scratch" } } },
      },
      [],
      { type: "ParentHoldsNone", why: "environment" },
    ],
    [
      "the parent's machine link comes from another Agent",
      { agents: { builder: { owner: ADA, spec: { linkFrom: "scratch" } } } },
      [],
      { type: "ParentHoldsNone", why: "subAgent" },
    ],
    [
      "the parent is itself a sub-agent",
      {
        agents: { builder: { owner: ADA }, root: { owner: ADA } },
        parents: { builder: "root" },
      },
      [],
      { type: "ParentHoldsNone", why: "subAgent" },
    ],
    [
      "a connection named is not one the parent holds",
      {},
      [ANTHROPIC.connectionId, "conn-kims"],
      { type: "NotHeld", connectionId: "conn-kims" },
    ],
    [
      "the parent holds as many sub-agents and Environments as the install allows",
      {
        agents: {
          builder: { owner: ADA, spec: { harness: "claude-code" } },
          tester: { owner: ADA },
          "pr-1": { owner: ADA, spec: { environmentOf: "builder" } },
        },
        parents: { tester: "builder", "pr-1": "builder" },
        max: 2,
      },
      [],
      { type: "TooMany", limit: 2 },
    ],
  ] as const)(
    "is refused when %s",
    async (_what, setup, connectionIds, error) => {
      const w = world(setup as Parameters<typeof world>[0]);
      const { create } = watchingCreate(w);
      const before = new Map(w.parents.rows);

      expect(
        await w.agents.createEnvironment({
          ...pr42,
          connectionIds: [...connectionIds],
        }),
      ).toEqual({ ok: false, error });

      expect(create).not.toHaveBeenCalled();
      expect(w.parents.rows).toEqual(before);
    },
  );

  // TEST_SCENARIO: the create fails before the Agent is written. The parent record goes with it, so the failed try does not count against the limit.
  it("leaves no record when the create left no Agent", async () => {
    const w = world({ createFails: true });

    await expect(w.agents.createEnvironment(pr42)).rejects.toThrow(
      "the cluster refused the Agent",
    );
    expect(w.parents.rows.size).toBe(0);
  });
});
