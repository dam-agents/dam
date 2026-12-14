// TEST_OVERVIEW: The Slack worker keeps each Agent's name, avatar and description for a while, so a busy channel does not read the Agent for every post. A change to the Agent, or word that any Agent may have changed, drops what it keeps, so a rename shows in the Agent's next post, and a read that began before the change keeps nothing, since it may hold the name from before.
import type { AgentsService } from "api-server-api";
import { describe, expect, it, vi } from "vitest";
import { configureLogger } from "../../core/logger.js";
import { slackWorkerHarness } from "../helpers/slack-worker.js";

configureLogger({ level: "error", write: () => {} });

async function renamable() {
  const agentNames: Record<string, string> = { "agent-1": "Scout" };
  const h = slackWorkerHarness({ agentNames });
  h.gw.setGrantedScopes(["chat:write", "chat:write.customize"]);
  await h.worker.connect();
  const postedAs = async () => {
    const before = h.gw.readOutbound().length;
    expect(await h.worker.postMessage("agent-1", "hello")).toMatchObject({
      ok: true,
    });
    return (h.gw.readOutbound()[before] as { username?: string }).username;
  };
  return { ...h, agentNames, postedAs };
}

describe("an Agent's name in Slack", () => {
  // TEST_SCENARIO: the worker keeps the name it read, so a rename it is not told of shows only later; told of the change, the next post carries the new name.
  it("follows a rename as soon as the worker hears of the change", async () => {
    const h = await renamable();
    expect(await h.postedAs()).toBe("Scout");

    h.agentNames["agent-1"] = "Ranger";
    expect(await h.postedAs()).toBe("Scout");

    h.worker.agentChanged("agent-1");
    expect(await h.postedAs()).toBe("Ranger");
  });

  // TEST_SCENARIO: the store says any Agent may have changed, as after it reconnects to its change feed, so every name the worker holds is read again.
  it("reads every Agent again when any may have changed", async () => {
    const h = await renamable();
    expect(await h.postedAs()).toBe("Scout");

    h.agentNames["agent-1"] = "Ranger";
    h.worker.agentChanged(null);
    expect(await h.postedAs()).toBe("Ranger");
  });

  // TEST_SCENARIO: the change arrives while a post is still reading the Agent's old name; that post goes out under the old name, and the one after it reads the Agent again rather than keeping what the earlier read found.
  it("keeps nothing from a read that began before the change", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const names: Record<string, string> = { "agent-1": "Scout" };
      let holdReads = true;
      const pending: Array<() => void> = [];
      let onReadStarted: (() => void) | null = null;
      const readStarted = new Promise<void>((resolve) => {
        onReadStarted = resolve;
      });
      const h = slackWorkerHarness({
        deps: {
          agents: () =>
            ({
              ensureReady: async () => {},
              get: async (id: string) => {
                const name = names[id];
                if (holdReads) {
                  onReadStarted?.();
                  onReadStarted = null;
                  await new Promise<void>((resolve) => pending.push(resolve));
                }
                return name ? { id, name, spec: { whispersOff: false } } : null;
              },
            }) as unknown as AgentsService,
        },
      });
      h.gw.setGrantedScopes(["chat:write", "chat:write.customize"]);
      await h.worker.connect();
      const postedAs = async () => {
        const before = h.gw.readOutbound().length;
        expect(await h.worker.postMessage("agent-1", "hello")).toMatchObject({
          ok: true,
        });
        return (h.gw.readOutbound()[before] as { username?: string }).username;
      };

      const firstPost = postedAs();
      await readStarted;

      vi.advanceTimersByTime(1);
      h.worker.agentChanged("agent-1");
      holdReads = false;
      for (const release of pending) release();
      expect(await firstPost).toBe("Scout");

      names["agent-1"] = "Ranger";
      expect(await postedAs()).toBe("Ranger");
    } finally {
      vi.useRealTimers();
    }
  });
});
