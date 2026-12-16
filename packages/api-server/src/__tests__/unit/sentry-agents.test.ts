// TEST_OVERVIEW: which Agents have Sentry on, the one read the gate, the policies and the policy's data take the switch from. An Agent has Sentry on when the install has Sentry on and its own switch or the switch of an Agent above it is on, so a sub-agent or App is under the rules of the Agent that launched it whether it was made before or after that switch was turned. The answer for one Agent and the list of every Agent agree, and a read that fails is never answered as Sentry off.
import { describe, expect, it } from "vitest";
import { createSentryAgents } from "../../modules/agents/services/sentry-agents.js";

function install(opts: {
  enabled?: boolean;
  switches: Record<string, boolean>;
  parents?: Record<string, string>;
  unreadable?: readonly string[];
}) {
  const switches = new Map(Object.entries(opts.switches));
  const parents = new Map(Object.entries(opts.parents ?? {}));
  const unreadable = new Set(opts.unreadable ?? []);
  const sentry = createSentryAgents({
    enabled: opts.enabled ?? true,
    agents: {
      get: async (id) => {
        if (unreadable.has(id))
          throw new Error(`the store did not answer for ${id}`);
        return switches.has(id) ? { spec: { sentry: switches.get(id) } } : null;
      },
      list: async () =>
        [...switches].map(([id, on]) => ({ id, spec: { sentry: on } })),
    },
    parents: {
      parentsOf: async (ids) =>
        new Map(
          ids.flatMap((id) =>
            parents.has(id) ? [[id, parents.get(id)!]] : [],
          ),
        ),
    },
  });
  /* UNIT_BOUNDARY_DESCRIPTION: each Agent's answer from `has`, checked against `now`, so the two reads cannot part. */
  async function on(): Promise<Record<string, boolean>> {
    const listed = new Set(await sentry.now());
    const answers = await Promise.all(
      [...switches.keys()].map(
        async (id) => [id, await sentry.has(id)] as const,
      ),
    );
    for (const [id, has] of answers) expect(listed.has(id)).toBe(has);
    return Object.fromEntries(answers);
  }
  return { switches, parents, on, sentry };
}

describe("which Agents have Sentry on", () => {
  // TEST_SCENARIO: sub-1 was made while its parent had Sentry off and has no switch of its own; the owner then turns Sentry on for the parent, and sub-1 has it on too, with no write to sub-1.
  it("covers a sub-agent made before its parent's switch was turned on", async () => {
    const world = install({
      switches: { parent: false, "sub-1": false, other: false },
      parents: { "sub-1": "parent" },
    });
    expect(await world.on()).toEqual({
      parent: false,
      "sub-1": false,
      other: false,
    });
    world.switches.set("parent", true);
    expect(await world.on()).toEqual({
      parent: true,
      "sub-1": true,
      other: false,
    });
  });

  // TEST_SCENARIO: the parent has Sentry on, and sub-2 is made after, stored with no switch of its own: it has Sentry on.
  it("covers a sub-agent made after its parent's switch was turned on", async () => {
    const world = install({ switches: { parent: true } });
    world.switches.set("sub-2", false);
    world.parents.set("sub-2", "parent");
    expect(await world.on()).toEqual({ parent: true, "sub-2": true });
  });

  // TEST_SCENARIO: the owner turns Sentry off on the parent: a sub-agent without a switch of its own has it off; one whose own switch is on keeps it on.
  it("follows the parent's switch when it is turned off", async () => {
    const world = install({
      switches: { parent: true, "sub-1": false, "sub-2": true },
      parents: { "sub-1": "parent", "sub-2": "parent" },
    });
    expect(await world.on()).toEqual({
      parent: true,
      "sub-1": true,
      "sub-2": true,
    });
    world.switches.set("parent", false);
    expect(await world.on()).toEqual({
      parent: false,
      "sub-1": false,
      "sub-2": true,
    });
  });

  // TEST_SCENARIO: a chain of two levels below the Agent whose switch is on, as the read sees it: the grandchild has Sentry on as well, and the sibling chain of an Agent with Sentry off does not.
  it("covers every Agent below one with Sentry on", async () => {
    const world = install({
      switches: {
        top: true,
        mid: false,
        low: false,
        other: false,
        "other-low": false,
      },
      parents: { mid: "top", low: "mid", "other-low": "other" },
    });
    expect(await world.on()).toEqual({
      top: true,
      mid: true,
      low: true,
      other: false,
      "other-low": false,
    });
  });

  // TEST_SCENARIO: an install with Sentry off: no Agent has it on, whatever the stored switches say, its own or its parent's.
  it("has none on when the install has Sentry off", async () => {
    const world = install({
      enabled: false,
      switches: { parent: true, "sub-1": false },
      parents: { "sub-1": "parent" },
    });
    expect(await world.on()).toEqual({ parent: false, "sub-1": false });
  });

  // TEST_SCENARIO: a chain of parents that names itself ends, and an Agent whose parent is not stored has only its own switch.
  it("ends a chain of parents that names itself", async () => {
    const world = install({
      switches: { a: false, b: false, orphan: true },
      parents: { a: "b", b: "a", orphan: "gone" },
    });
    expect(await world.on()).toEqual({ a: false, b: false, orphan: true });
  });

  // TEST_SCENARIO: sub-1 has no switch of its own and its launcher's read fails: whether sub-1 has Sentry on is not answered, never answered off, so the caller refuses its calls instead of deciding them as with Sentry off. The same holds when sub-1's own read fails.
  it("answers nothing, not off, when the read of a launcher or of the Agent fails", async () => {
    const launcherUnread = install({
      switches: { parent: true, "sub-1": false },
      parents: { "sub-1": "parent" },
      unreadable: ["parent"],
    });
    await expect(launcherUnread.sentry.has("sub-1")).rejects.toThrow(
      "the store did not answer for parent",
    );
    const ownUnread = install({
      switches: { "sub-1": true },
      unreadable: ["sub-1"],
    });
    await expect(ownUnread.sentry.has("sub-1")).rejects.toThrow(
      "the store did not answer for sub-1",
    );
  });
});
