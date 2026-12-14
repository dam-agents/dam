// TEST_OVERVIEW: a disabled Agent stays down until its owner enables it. Disabling stamps the stop request, and no wake path clears it while the disabled mark stands: an explicit wake answers "disabled", a schedule poke writes nothing, and a relay's ensureReady fails with a stopped error that says the Agent is disabled. Enabling clears both marks but leaves the Agent asleep until its next use.
import { describe, expect, it } from "vitest";
import { createAgentsRepository } from "../../modules/agents/infrastructure/agents-repository.js";
import { createLiveAgentStateCache } from "../../modules/agents/infrastructure/agent-state-cache.js";
import type { KubeObject } from "../../modules/agents/infrastructure/k8s.js";
import { fakeK8s } from "../helpers/fake-k8s.js";

const STOP = "agent-platform.ai/stop-requested";
const DISABLED = "agent-platform.ai/disabled";
const ACTIVITY = "agent-platform.ai/last-activity";

function setup(opts: { disableDuringSleep?: boolean } = {}) {
  const { client, store } = fakeK8s([
    {
      metadata: {
        name: "a1",
        annotations: {
          "agent-platform.ai/reclaimed-at": "2026-10-15T10:00:00Z",
        },
      },
      spec: { name: "a1" },
      status: {
        conditions: [{ type: "Ready", status: "False", reason: "Hibernated" }],
      },
    } as KubeObject,
  ]);
  if (opts.disableDuringSleep) {
    const patch = client.patchCustomObject.bind(client);
    client.patchCustomObject = async (plural, name, body) => {
      const merged = await patch(plural, name, body);
      const written = (body as KubeObject).metadata?.annotations ?? {};
      if (written[STOP] && !written[DISABLED] && written[ACTIVITY]) {
        const raced = store.get(name)!;
        raced.metadata!.annotations![DISABLED] = "2026-10-15T09:59:59Z";
      }
      return merged;
    };
  }
  const repo = createAgentsRepository(
    client,
    createLiveAgentStateCache(client),
  );
  const annotations = () => store.get("a1")?.metadata?.annotations ?? {};
  return { repo, annotations };
}

describe("a disabled agent", () => {
  // TEST_SCENARIO: once disabled, an explicit wake and a schedule poke leave the stop request standing, and a relay's ensureReady is refused as disabled. A reclaim mark goes, so the agent reads disabled rather than put to sleep automatically.
  it("refuses every wake while the disabled mark stands", async () => {
    const { repo, annotations } = setup();
    expect((await repo.setDisabled("a1", true))?.disabled).toBe(true);
    const stamp = annotations()[STOP];
    expect(stamp).toBeTruthy();
    expect(annotations()["agent-platform.ai/reclaimed-at"]).toBe("");

    expect(await repo.wake("a1")).toEqual({
      ok: false,
      error: { type: "AgentDisabled" },
    });
    expect(await repo.wakeIfHibernated("a1")).toBeNull();
    await expect(repo.ensureReady("a1")).rejects.toMatchObject({
      name: "AgentStoppedError",
      disabled: true,
    });
    expect(annotations()[STOP]).toBe(stamp);
  });

  // TEST_SCENARIO: a sleep asked of a disabled agent writes nothing, so no settle-watcher later clears the stop request that keeps it down.
  it("ignores a sleep, which would otherwise clear its stop request", async () => {
    const { repo, annotations } = setup();
    await repo.setDisabled("a1", true);
    const stamp = annotations()[STOP];
    expect(await repo.requestSleep("a1")).toMatchObject({ disabled: true });
    expect(annotations()[STOP]).toBe(stamp);
  });

  // TEST_SCENARIO: a disable that lands while a sleep is being written keeps the mark, though the sleep's stop stamp overwrote its own; once the agent is down, the sleep's settle must leave that stamp standing, since with it gone nothing would hold the disabled agent down.
  it("keeps the stop request of a disable that raced a sleep", async () => {
    const { repo, annotations } = setup({ disableDuringSleep: true });
    await repo.requestSleep("a1");
    const stamp = annotations()[STOP];
    expect(stamp).toBeTruthy();
    expect(annotations()[DISABLED]).toBeTruthy();

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(annotations()[STOP]).toBe(stamp);
  });

  // TEST_SCENARIO: a disable records who made it, so the UI can name them; an enable clears the name with the mark.
  it("records who disabled it until it is enabled", async () => {
    const { repo, annotations } = setup();
    const disabled = await repo.setDisabled("a1", true, "editor@example.com");
    expect(disabled?.disabledBy).toBe("editor@example.com");
    expect(annotations()["agent-platform.ai/disabled-by"]).toBe(
      "editor@example.com",
    );

    const enabled = await repo.setDisabled("a1", false);
    expect(enabled?.disabledBy).toBeUndefined();
    expect(annotations()["agent-platform.ai/disabled-by"]).toBe("");
  });

  // TEST_SCENARIO: enabling clears both marks with a stale activity clock, so the agent stays asleep; the next wake then goes through.
  it("stays asleep after it is enabled, until its next wake", async () => {
    const { repo, annotations } = setup();
    await repo.setDisabled("a1", true);
    const enabled = await repo.setDisabled("a1", false);
    expect(enabled).toMatchObject({ disabled: false, stopRequested: false });
    expect(annotations()[ACTIVITY]).toBe("1970-01-01T00:00:00Z");

    expect(await repo.wake("a1")).toMatchObject({
      ok: true,
      value: { disabled: false },
    });
    expect(annotations()[DISABLED]).toBe("");
    expect(annotations()[ACTIVITY]).not.toBe("1970-01-01T00:00:00Z");
  });
});
