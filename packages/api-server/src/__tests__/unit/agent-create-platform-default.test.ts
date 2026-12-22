// TEST_OVERVIEW: every new Agent with a harness holds its owner's platform Connection as itself: a key of its own, which holds what an Agent may do on itself and its sub-agents. The grant and its key are written before the Agent, and the Agent's first record names the Connection only together with that key, so its gateway is built once and never holds the Connection's own key. A create that names the Connection gets the same. Only the platform's own provisioning of the assistant holds it with the owner's access. An Environment gets none, a child that keeps in step with its parent follows the parent, and a default that cannot be written never costs the create.
import { platformOwnScope } from "api-server-api";
import type { GrantScope } from "api-server-api";
import { describe, expect, it, vi } from "vitest";

import { stubAgentsService } from "../helpers/agents-service-stub.js";

const OWN: GrantScope = platformOwnScope();
const PLATFORM = "conn-platform";

interface Applied {
  connectionIds: string[];
  scopes?: Map<string, GrantScope>;
  asOwner?: Set<string>;
}

const KEY = "agent-key";

function service(
  opts: {
    platform?: string | null;
    apply?: (sel: Applied) => Promise<void>;
    grant?: (sel: Applied) => Promise<void>;
    persist?: () => Promise<void>;
  } = {},
) {
  const applied = vi.fn(async (_agentId: string, sel: Applied) => {
    await opts.apply?.(sel);
  });
  const granted = vi.fn(async (_agentId: string, sel: Applied) => {
    await opts.grant?.(sel);
    return {
      grantedConnectionIds: [...new Set(sel.connectionIds)],
      derivedCredentials: sel.connectionIds
        .filter((id) => sel.scopes?.has(id))
        .map((connectionId) => ({ connectionId, key: KEY })),
      heldThroughParent: null,
    };
  });
  const ungranted = vi.fn(async (_agentId: string) => {});
  const stub = stubAgentsService(() => ({}), {
    grantProvisioner: {
      resolveSpecGrants: async (sel) => ({
        grantedConnectionIds: sel.connectionIds,
      }),
      defaultProviders: async () => ({ ids: [], source: "harness" as const }),
      applyAfterCreate: applied,
      grantBeforeCreate: granted,
      ungrantBeforeCreate: ungranted,
      inherited: async () => new Map(),
      platformConnection: async () =>
        opts.platform === undefined ? PLATFORM : opts.platform,
      accounts: async () => [],
      providerHarnesses: async () => new Map(),
      heldBy: async () => ({ connectionIds: [], providers: [] }),
    },
  });
  if (opts.persist) {
    const write = stub.persist.getMockImplementation()!;
    stub.persist.mockImplementation(async (...args) => {
      await opts.persist!();
      return write(...args);
    });
  }
  const firstSpec = () =>
    (stub.persist.mock.calls[0]![0].grantedConnectionIds ?? []) as string[];
  const firstDerived = () => stub.persist.mock.calls[0]![0].derivedCredentials;
  return { ...stub, applied, granted, ungranted, firstSpec, firstDerived };
}

const agent = { name: "helper", image: "example.com/agent:latest" };

describe("the platform Connection of a new Agent", () => {
  // TEST_SCENARIO: a person creates an Agent and names no Connection. The grant and the Agent's own key are written first, and the Agent is written once, with the platform Connection and that key in its first spec, so its gateway is built once and it calls the platform as itself from its first turn; the set made once it exists only projects that grant.
  it("is granted as the Agent itself when the create names nothing", async () => {
    const {
      agents,
      applied,
      granted,
      persist,
      patchSpec,
      firstSpec,
      firstDerived,
    } = service();
    await agents.create(agent);

    expect(persist).toHaveBeenCalledTimes(1);
    expect(patchSpec).not.toHaveBeenCalled();

    expect(granted).toHaveBeenCalledExactlyOnceWith(
      expect.any(String),
      expect.objectContaining({
        connectionIds: [PLATFORM],
        scopes: new Map([[PLATFORM, OWN]]),
      }),
    );
    expect(granted.mock.invocationCallOrder[0]).toBeLessThan(
      persist.mock.invocationCallOrder[0]!,
    );
    expect(firstSpec()).toEqual([PLATFORM]);
    expect(firstDerived()).toEqual([{ connectionId: PLATFORM, key: KEY }]);
    expect(applied).toHaveBeenCalledExactlyOnceWith(
      expect.any(String),
      expect.objectContaining({
        connectionIds: [PLATFORM],
        scopes: new Map([[PLATFORM, OWN]]),
      }),
    );
    expect(applied.mock.calls[0]![1]).not.toHaveProperty("asOwner");
  });

  // TEST_SCENARIO: a create names the platform Connection among its Connections, as the web app, the CLI or a starter kit may. Naming it is not asking for the owner's access: the Agent still holds it as itself, and its first spec names both Connections with the key of the platform one only.
  it("is held as the Agent itself when the create names it", async () => {
    const { agents, applied, firstSpec, firstDerived } = service();
    await agents.create({ ...agent, connectionIds: [PLATFORM, "conn-slack"] });

    expect(firstSpec()).toEqual([PLATFORM, "conn-slack"]);
    expect(firstDerived()).toEqual([{ connectionId: PLATFORM, key: KEY }]);
    const sel = applied.mock.calls[0]![1];
    expect(sel.connectionIds).toEqual([PLATFORM, "conn-slack"]);
    expect(sel.scopes).toEqual(new Map([[PLATFORM, OWN]]));
    expect(sel).not.toHaveProperty("asOwner");
  });

  // TEST_SCENARIO: the platform makes the assistant, which acts for its owner on the platform. Its create says so, and the Connection is in its first spec with no scope, held with the owner's access.
  it("is held with the owner's access only when the platform's provisioning says so", async () => {
    const { agents, applied, firstSpec, firstDerived } = service();
    await agents.create({
      ...agent,
      connectionIds: [PLATFORM],
      platformAsOwner: true,
    });

    expect(firstSpec()).toEqual([PLATFORM]);
    expect(firstDerived()).toBeUndefined();
    const sel = applied.mock.calls[0]![1];
    expect(sel).not.toHaveProperty("scopes");
    expect([...sel.asOwner!]).toEqual([PLATFORM]);
  });

  // TEST_SCENARIO: an Environment has no harness that could call the platform, so it is given no Connection it did not take from its parent.
  it("is not given to an Environment", async () => {
    const { agents, applied, firstSpec } = service();
    await agents.create({ ...agent, environmentOf: "agent-parent" });

    expect(firstSpec()).toEqual([]);
    expect(applied).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: a sub-agent holds the platform Connection only when its parent does, and its create names it then, so a create with a parent that names nothing gets no default. An Agent with no parent gets the default.
  it("is not given to a sub-agent whose create names nothing, and is given to an Agent with no parent", async () => {
    const child = service();
    await child.agents.create({ ...agent, parentAgentId: "agent-parent" });
    expect(child.applied).not.toHaveBeenCalled();

    const alone = service();
    await alone.agents.create({ ...agent });
    expect(alone.applied.mock.calls[0]![1].scopes).toEqual(
      new Map([[PLATFORM, OWN]]),
    );
  });

  // TEST_SCENARIO: the platform grant cannot be written before the Agent, as when its key cannot be issued. The create still succeeds: the Agent is written with the Connection it named and without the platform Connection, so a default the Agent did not ask for never costs it the Agent or its other Connections.
  it("never fails the create when the default's key cannot be issued", async () => {
    const { agents, applied, firstSpec, firstDerived } = service({
      grant: async (sel) => {
        if (sel.connectionIds.includes(PLATFORM))
          throw new Error("key store down");
      },
    });
    await expect(
      agents.create({ ...agent, connectionIds: ["conn-slack"] }),
    ).resolves.toBeDefined();

    expect(firstSpec()).toEqual(["conn-slack"]);
    expect(firstDerived()).toBeUndefined();
    expect(applied.mock.calls.map((c) => c[1].connectionIds)).toEqual([
      ["conn-slack"],
    ]);
  });

  // TEST_SCENARIO: the grants were written, and setting them again once the Agent exists fails. The create still succeeds, and the Connection it named is granted without the platform Connection.
  it("never fails the create when the default cannot be written", async () => {
    const { agents, applied } = service({
      apply: async (sel) => {
        if (sel.connectionIds.includes(PLATFORM))
          throw new Error("key store down");
      },
    });
    await expect(
      agents.create({ ...agent, connectionIds: ["conn-slack"] }),
    ).resolves.toBeDefined();

    expect(applied.mock.calls.map((c) => c[1].connectionIds)).toEqual([
      ["conn-slack", PLATFORM],
      ["conn-slack"],
    ]);
  });

  // TEST_SCENARIO: a create that named the platform Connection itself asked for it, so a failure to grant it is the create's own failure, as for any Connection it names.
  it("fails the create when a Connection it named cannot be granted", async () => {
    const { agents } = service({
      apply: async () => {
        throw new Error("key store down");
      },
    });
    await expect(
      agents.create({ ...agent, connectionIds: [PLATFORM] }),
    ).rejects.toThrow(/key store down/);
  });

  // TEST_SCENARIO: the Agent is not written, after its grants were. They are taken back, with their key, so nothing is left for an Agent that does not exist.
  it("takes the grants back when the Agent is not written", async () => {
    const { agents, ungranted } = service({
      persist: async () => {
        throw new Error("store down");
      },
    });
    await expect(agents.create(agent)).rejects.toThrow(/store down/);

    expect(ungranted).toHaveBeenCalledExactlyOnceWith(expect.any(String));
  });

  // TEST_SCENARIO: an install with no platform Connection gives a new Agent none, and the create goes on as before.
  it("is skipped on an install without one", async () => {
    const { agents, applied, firstSpec } = service({ platform: null });
    await agents.create(agent);

    expect(firstSpec()).toEqual([]);
    expect(applied).not.toHaveBeenCalled();
  });
});
