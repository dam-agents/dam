// TEST_OVERVIEW: the refresh the egress check starts when a gateway holds a credential its Agent's grant no longer names. The scenarios pin that it runs as the Agent's owner, that repeated requests start one refresh and not one each, and that a failure stays with it.
import { describe, expect, it, vi } from "vitest";
import { createGrantRefresher } from "../../modules/connections/services/grant-refresher.js";

function world(refresh = vi.fn(async () => {})) {
  let at = 0;
  const start = createGrantRefresher({
    ownerOf: async (agentId) => (agentId === "gone" ? null : "ada"),
    refresh,
    now: () => at,
  });
  const settled = () => new Promise((done) => setImmediate(done));
  return {
    refresh,
    start: async (agentId: string) => {
      start(agentId, "conn-1");
      await settled();
    },
    pass: (ms: number) => {
      at += ms;
    },
  };
}

describe("the refresh of a gateway with an old credential", () => {
  it("runs as the Agent's owner", async () => {
    const w = world();
    await w.start("tester");
    expect(w.refresh).toHaveBeenCalledWith("ada", "tester", "conn-1");
  });

  it("runs once for an Agent that keeps asking, and again after a pause", async () => {
    const w = world();
    await w.start("tester");
    await w.start("tester");
    await w.start("builder");
    expect(w.refresh).toHaveBeenCalledTimes(2);
    w.pass(30_000);
    await w.start("tester");
    expect(w.refresh).toHaveBeenCalledTimes(3);
  });

  it("does nothing for an Agent that is gone", async () => {
    const w = world();
    await w.start("gone");
    expect(w.refresh).not.toHaveBeenCalled();
  });

  it("keeps a failure from its caller", async () => {
    const w = world(
      vi.fn(async () => {
        throw new Error("database is away");
      }),
    );
    await expect(w.start("tester")).resolves.toBeUndefined();
  });
});
