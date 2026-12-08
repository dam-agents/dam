// TEST_OVERVIEW: every new Agent with a harness holds its owner's platform Connection as itself: a key of its own, which the platform admits to nothing, written once the Agent exists, so its first spec never names the Connection's own key. A create that names the Connection gets the same. Only the platform's own provisioning of the assistant holds it with the owner's access. An Environment gets none, a child that keeps in step with its parent follows the parent, and a default that cannot be written never costs the create.
import type { GrantScope } from "api-server-api";
import { describe, expect, it, vi } from "vitest";

import { stubAgentsService } from "../helpers/agents-service-stub.js";

const OWN: GrantScope = { kind: "platform", reach: "own" };
const PLATFORM = "conn-platform";

interface Applied {
  connectionIds: string[];
  scopes?: Map<string, GrantScope>;
  asOwner?: Set<string>;
}

function service(
  opts: {
    platform?: string | null;
    apply?: (sel: Applied) => Promise<void>;
  } = {},
) {
  const applied = vi.fn(async (_agentId: string, sel: Applied) => {
    await opts.apply?.(sel);
  });
  const stub = stubAgentsService(() => ({}), {
    grantProvisioner: {
      resolveSpecGrants: async (sel) => ({
        grantedConnectionIds: sel.connectionIds,
      }),
      defaultProviders: async () => ({ ids: [], source: "harness" as const }),
      applyAfterCreate: applied,
      inherited: async () => new Map(),
      platformConnection: async () =>
        opts.platform === undefined ? PLATFORM : opts.platform,
      accounts: async () => [],
      providerHarnesses: async () => new Map(),
      heldBy: async () => ({ connectionIds: [], providers: [] }),
    },
  });
  const firstSpec = () =>
    (stub.persist.mock.calls[0]![0].grantedConnectionIds ?? []) as string[];
  return { ...stub, applied, firstSpec };
}

const agent = { name: "helper", image: "example.com/agent:latest" };

describe("the platform Connection of a new Agent", () => {
  // TEST_SCENARIO: a person creates an Agent and names no Connection. The Agent's first spec names none, and once it exists it is granted the owner's platform Connection with its own scope, so it calls the platform as itself from its first turn.
  it("is granted as the Agent itself when the create names nothing", async () => {
    const { agents, applied, firstSpec } = service();
    await agents.create(agent);

    expect(firstSpec()).toEqual([]);
    expect(applied).toHaveBeenCalledExactlyOnceWith(
      expect.any(String),
      expect.objectContaining({
        connectionIds: [PLATFORM],
        scopes: new Map([[PLATFORM, OWN]]),
      }),
    );
    expect(applied.mock.calls[0]![1]).not.toHaveProperty("asOwner");
  });

  // TEST_SCENARIO: a create names the platform Connection among its Connections, as the web app, the CLI or a starter kit may. Naming it is not asking for the owner's access: the Agent still holds it as itself, and it stays out of the first spec while the other Connection is in it.
  it("is held as the Agent itself when the create names it", async () => {
    const { agents, applied, firstSpec } = service();
    await agents.create({ ...agent, connectionIds: [PLATFORM, "conn-slack"] });

    expect(firstSpec()).toEqual(["conn-slack"]);
    const sel = applied.mock.calls[0]![1];
    expect(sel.connectionIds).toEqual([PLATFORM, "conn-slack"]);
    expect(sel.scopes).toEqual(new Map([[PLATFORM, OWN]]));
    expect(sel).not.toHaveProperty("asOwner");
  });

  // TEST_SCENARIO: the platform makes the assistant, which acts for its owner on the platform. Its create says so, and the Connection is in its first spec with no scope, held with the owner's access.
  it("is held with the owner's access only when the platform's provisioning says so", async () => {
    const { agents, applied, firstSpec } = service();
    await agents.create({
      ...agent,
      connectionIds: [PLATFORM],
      platformAsOwner: true,
    });

    expect(firstSpec()).toEqual([PLATFORM]);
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

  // TEST_SCENARIO: a child that keeps in step with its parent's Connections holds what the parent holds, so a default of its own would be taken away at the parent's next change; it gets none. A child that takes no Connection from its parent is an Agent like any other and gets the default.
  it("follows the parent for a child kept in step, and is given to a child that takes none", async () => {
    const inheritance = {
      parentAgentId: "agent-parent",
      egressFrom: "parent" as const,
    };
    const mirrored = service();
    await mirrored.agents.create({
      ...agent,
      inheritance: { ...inheritance, connectionsFrom: "parent" },
    });
    expect(mirrored.applied).not.toHaveBeenCalled();

    const alone = service();
    await alone.agents.create({
      ...agent,
      inheritance: { ...inheritance, connectionsFrom: "none" },
    });
    expect(alone.applied.mock.calls[0]![1].scopes).toEqual(
      new Map([[PLATFORM, OWN]]),
    );
  });

  // TEST_SCENARIO: the Agent's key cannot be issued when the grants are written. The create still succeeds, and the Connection it named is granted without the platform Connection, so a default the Agent did not ask for never costs it the Agent or its other Connections.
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

  // TEST_SCENARIO: an install with no platform Connection gives a new Agent none, and the create goes on as before.
  it("is skipped on an install without one", async () => {
    const { agents, applied, firstSpec } = service({ platform: null });
    await agents.create(agent);

    expect(firstSpec()).toEqual([]);
    expect(applied).not.toHaveBeenCalled();
  });
});
