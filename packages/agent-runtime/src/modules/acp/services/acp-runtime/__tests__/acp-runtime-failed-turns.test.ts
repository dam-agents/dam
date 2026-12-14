import { describe, it, expect } from "vitest";
import { NO_MODEL_REASON } from "agent-runtime-api";
import {
  PROCESS_DIED,
  createClient,
  createSessionMetadata,
  createWorld,
  frames,
  keepsEveryTask,
  promptTextsOf,
  type Client,
  type SessionMetadata,
  type World,
} from "./acp-world.js";
import { noopAgentRequests } from "../pending-agent-requests.js";
import { createBackgroundWorkRegistry } from "../../background-work-registry.js";
import { createLeaseRouter } from "../../lease-router.js";

/**
 * TEST_OVERVIEW: the failed mark of a Session.
 *
 * A Session is failed when its last turn ended with an error: the harness
 * answered session/prompt with an error or lost the Session, or no model could
 * serve the prompt. The mark is about the last turn only. It clears when the
 * next turn starts, a prompt turn or an Autonomous Turn, and it is never set
 * while another turn of the Session runs.
 */

const SESSION = "sess-failed";
const MODEL = "ibm/aws/claude-opus-4-8";
const MODEL_REFUSED = { code: -32000, message: "model refused" };

function openSession(world: World): Client {
  const alice = world.connect();
  alice.send(frames.newSession(1));
  world.harness().replyTo("session/new", { sessionId: SESSION });
  return alice;
}

function failedOf(meta: SessionMetadata): boolean | undefined {
  return meta.store.get(SESSION)?.failed;
}

function createRoutedWorld() {
  let aliases = ["ibm"];
  const meta = createSessionMetadata();
  let world: World | null = null;
  const router = createLeaseRouter({
    defaultHarness: "claude-code",
    harnessKnown: () => true,
    providerAliases: () => aliases,
    aliasOfConnection: () => null,
    modelRequired: () => true,
    initializeFor: () => null,
    listSessions: () => ({ sessions: [] }),
    sessionMetadata: meta.store,
    backgroundWork: createBackgroundWorkRegistry({
      keepPolicy: keepsEveryTask,
    }),
    keepPolicy: { keptProcessCount: () => 0, openLinkCount: () => 0 },
    agentRequests: noopAgentRequests,
    log: () => {},
    createRuntime: (_pair, scoped) => {
      world = createWorld({
        sessionMetadata: meta.store,
        backgroundWork: scoped.backgroundWork,
        onHarnessExited: scoped.onHarnessExited,
        agentRequests: scoped.agentRequests,
      });
      return world.runtime;
    },
  });
  return {
    meta,
    connect(): Client {
      const { client, channel } = createClient();
      router.attach(channel);
      return client;
    },
    harness() {
      if (world === null) throw new Error("no harness has been started yet");
      return world.harness();
    },
    dropProviders() {
      aliases = [];
    },
  };
}

describe("acp-runtime: failed turns", () => {
  /**
   * TEST_SCENARIO: The harness answers a prompt with a JSON-RPC error while
   * another prompt waits in the queue. The Prompt Scheduler starts the queued
   * prompt before the runtime reads the error of the turn that ended. The
   * Session must not be marked failed while the queued turn runs, because the
   * mark is about the last turn. When that turn fails too, the mark is set.
   */
  it("should not mark the Session failed while the queued turn after a failed one runs", () => {
    const meta = createSessionMetadata();
    const world = createWorld({ sessionMetadata: meta.store });
    const alice = openSession(world);
    alice.send(frames.prompt(2, SESSION, "first task"));
    alice.send(frames.prompt(3, SESSION, "second task"));

    world.harness().refuseTo("session/prompt", MODEL_REFUSED);

    expect(promptTextsOf(world.harness())).toEqual([
      "first task",
      "second task",
    ]);
    expect(failedOf(meta)).toBeUndefined();

    world.harness().refuseTo("session/prompt", MODEL_REFUSED);

    expect(failedOf(meta)).toBe(true);
  });

  /**
   * TEST_SCENARIO: A prompt turn fails, and later the harness works on its own,
   * for example when a background task it started finishes. That work opens an
   * Autonomous Turn, which is now the last turn of the Session. The mark of the
   * failed prompt turn must clear when it starts.
   */
  it("should clear the mark when an Autonomous Turn starts", () => {
    const meta = createSessionMetadata();
    const world = createWorld({ sessionMetadata: meta.store });
    const alice = openSession(world);
    alice.send(frames.prompt(2, SESSION, "first task"));
    world.harness().refuseTo("session/prompt", MODEL_REFUSED);
    expect(failedOf(meta)).toBe(true);

    world
      .harness()
      .emit(frames.agentMessage(SESSION, "the background task finished"));

    expect(failedOf(meta)).toBeUndefined();
  });

  /**
   * TEST_SCENARIO: A turn runs when the agent loses the provider of the
   * Session's model. A second prompt to the Session is refused because no
   * model serves it. The running turn is the last turn, so the refusal must not
   * mark the Session, and the turn then ends well.
   */
  it("should not mark the Session failed for a prompt refused for no model while a turn runs", () => {
    const world = createRoutedWorld();
    const alice = world.connect();
    alice.send({
      jsonrpc: "2.0",
      id: 1,
      method: "session/new",
      params: { cwd: ".", _meta: { platform: { model: MODEL } } },
    });
    world.harness().replyTo("session/new", { sessionId: SESSION });
    alice.send(frames.prompt(2, SESSION, "first task"));
    expect(promptTextsOf(world.harness())).toEqual(["first task"]);

    world.dropProviders();
    alice.send(frames.prompt(3, SESSION, "second task"));
    expect(alice.reply(3)?.error).toMatchObject({
      data: { platform: { reason: NO_MODEL_REASON } },
    });

    world.harness().replyTo("session/prompt", { stopReason: "end_turn" });

    expect(failedOf(world.meta)).toBeUndefined();
  });

  /**
   * TEST_SCENARIO: The harness loses the Session mid-turn while only a setting
   * waits behind the turn. The runtime loads the Session back for the setting,
   * and no prompt runs after the lost turn, so the Session must be failed, also
   * when loading it back fails.
   */
  it("should mark a lost Session failed when only a setting waits behind the turn", () => {
    const meta = createSessionMetadata();
    const world = createWorld({ sessionMetadata: meta.store });
    const alice = openSession(world);
    alice.send(frames.prompt(2, SESSION, "first task"));
    alice.send({
      jsonrpc: "2.0",
      id: 3,
      method: "session/set_mode",
      params: { sessionId: SESSION, modeId: "plan" },
    });

    world.harness().refuseTo("session/prompt", PROCESS_DIED);
    expect(world.harness().received("session/load")).toHaveLength(1);
    world
      .harness()
      .refuseTo("session/load", { code: -32603, message: "Internal error" });

    expect(failedOf(meta)).toBe(true);
  });
});
