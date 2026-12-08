// TEST_OVERVIEW: the pass that gives the Agents made before every Agent held the platform Connection that Connection, as themselves. It hands each owner's service the owner's Agents with a harness, and the owner's Environments apart, which are given nothing and only narrowed, and an owner whose service fails does not stop the others.
import { describe, expect, it, vi } from "vitest";

import { grantPlatformDefaults } from "../../modules/connections/sagas/platform-default-grants.js";

const agent = (
  id: string,
  owner: string | undefined,
  environmentOf?: string,
) => ({
  id,
  owner,
  spec: { ...(environmentOf ? { environmentOf } : {}) },
});

describe("the pass over Agents made before the default", () => {
  // TEST_SCENARIO: two owners have Agents, one of them an Environment, and one Agent has no owner. Each owner's service is given that owner's Agents with a harness, and its Environments apart, so an Environment is never given the Connection and can still be narrowed. The pass answers how many grants were written.
  it("hands each owner its own Agents, and its Environments apart", async () => {
    const asked = new Map<string, readonly string[]>();
    const environments = new Map<string, readonly string[]>();
    const granted = await grantPlatformDefaults(
      async () => [
        agent("a1", "alice"),
        agent("a2", "alice"),
        agent("env", "alice", "a1"),
        agent("b1", "bob"),
        agent("orphan", undefined),
      ],
      (owner) => ({
        grantPlatformDefaults: async (ids, environmentIds = []) => {
          asked.set(owner, ids);
          environments.set(owner, environmentIds);
          return owner === "bob"
            ? null
            : { granted: ids.length, narrowed: 0, failed: 0 };
        },
      }),
    );
    expect(asked).toEqual(
      new Map([
        ["alice", ["a1", "a2"]],
        ["bob", ["b1"]],
      ]),
    );
    expect(environments).toEqual(
      new Map([
        ["alice", ["env"]],
        ["bob", []],
      ]),
    );
    expect(granted).toBe(2);
  });

  // TEST_SCENARIO: the first owner's service throws. The second owner is still served, so one owner's broken key store does not keep every other owner's Agents without the Connection.
  it("goes on to the next owner when one fails", async () => {
    const served = vi.fn(async () => ({ granted: 1, narrowed: 0, failed: 0 }));
    const granted = await grantPlatformDefaults(
      async () => [agent("a1", "alice"), agent("b1", "bob")],
      (owner) => ({
        grantPlatformDefaults:
          owner === "alice"
            ? async () => {
                throw new Error("key store down");
              }
            : served,
      }),
    );
    expect(served).toHaveBeenCalledWith(["b1"], []);
    expect(granted).toBe(1);
  });
});
