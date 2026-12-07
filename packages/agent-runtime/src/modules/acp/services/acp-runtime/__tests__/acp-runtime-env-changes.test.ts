import { describe, it, expect, afterEach, vi } from "vitest";
import {
  createClient,
  createSessionMetadata,
  createWorld,
  frames,
} from "./acp-world.js";
import type { DocumentStoreBackend } from "../../../../../core/document-store.js";
import { createUndeliveredPromptStore } from "../../../infrastructure/undelivered-prompt-store.js";

/**
 * TEST_OVERVIEW: applying an env change to a running sandbox.
 *
 * The harness reads env once, at spawn. A credential granted or rotated
 * later reaches the agent only when the harness process is recycled. The
 * runtime must do that swap without cutting off anyone's work: right away
 * when the sandbox is idle, after the running turn ends when it is not,
 * and — when the caller forces it — after a bounded grace period even if
 * work never drains, so a revoked credential cannot stay usable forever.
 * The idle and mid-turn swaps are pinned in
 * `acp-runtime-mass-disconnect.test.ts`.
 */

const SESSION = "sess-env";

let tick = 0;
const clock = (): string => `t${String(++tick).padStart(6, "0")}`;

function createMemoryBackend(): DocumentStoreBackend {
  return {
    open(_name, opts) {
      let state = opts.initial();
      return {
        read: () => state,
        write(next) {
          state = next;
        },
      };
    },
  };
}

describe("acp-runtime: env changes", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /**
   * TEST_SCENARIO: An env change forces a recycle while messages are still
   * queued behind the running turn. Those prompts exist nowhere but this
   * process — the harness has never seen them — so killing it would lose
   * work the user was told was waiting, and no client is left holding a copy
   * to report it either.
   *
   * A queue may not be discarded anywhere without being written down first,
   * so every route that drops one — a session being released, the harness
   * going down — hands its prompts to the same recorder. This is the route
   * only the runtime can see: a browser cannot make a harness exit, and the
   * client that sent the prompts may be long gone by the time it happens.
   */
  it("should record queued prompts as undelivered when the harness goes down", () => {
    const undelivered = createUndeliveredPromptStore(
      createMemoryBackend(),
      clock,
    );
    vi.useFakeTimers();
    const metadata = createSessionMetadata();
    const world = createWorld({
      undeliveredPrompts: undelivered,
      sessionMetadata: metadata.store,
      envForceRecycleMs: 60_000,
    });

    const client = world.connect();
    client.send(frames.newSession(1));
    world.harness().replyTo("session/new", { sessionId: SESSION });
    client.send(frames.prompt(2, SESSION, "run the migration"));
    client.send(frames.prompt(3, SESSION, "then check the logs"));

    world.runtime.refreshEnv({ force: true });
    vi.advanceTimersByTime(60_000);

    expect(
      undelivered
        .readFor(SESSION)
        .flatMap((p) => p.blocks.map((b) => (b.type === "text" ? b.text : ""))),
    ).toEqual(["run the migration", "then check the logs"]);
  });

  /**
   * TEST_SCENARIO: An env change lands while a session setting (a mode
   * switch) waits for the harness's answer, with no turn running. The
   * setting keeps the runtime busy for that moment only; its answer is the
   * idle edge, and the env change must apply there rather than wait for the
   * grace period — or, for a value-only change that is never forced, wait
   * until some later turn happens to end.
   */
  it("should recycle when the last setting answer leaves the runtime idle", () => {
    const world = createWorld();
    const client = world.connect();
    client.send(frames.newSession(1));
    world.harness().replyTo("session/new", { sessionId: SESSION });
    client.send({
      jsonrpc: "2.0",
      id: 2,
      method: "session/set_mode",
      params: { sessionId: SESSION, modeId: "plan" },
    });

    world.runtime.refreshEnv({ force: false });
    expect(world.harness().killed()).toBe(false);

    world.harness().replyTo("session/set_mode", {});

    expect(world.harness().killed()).toBe(true);
  });

  /**
   * TEST_SCENARIO: An env change lands while the harness waits on a client
   * for a request that names no session. The client's answer is the idle
   * edge: no turn ends after it to apply the change.
   */
  it("should recycle when a client answers the last open agent request", () => {
    const world = createWorld();
    const client = world.connect();
    client.send(frames.initialize(1));
    world.harness().replyTo("initialize", { agentCapabilities: {} });
    world
      .harness()
      .emit({ jsonrpc: "2.0", id: 900, method: "x/ask", params: {} });

    world.runtime.refreshEnv({ force: false });
    expect(world.harness().killed()).toBe(false);

    client.send({ jsonrpc: "2.0", id: 900, result: {} });

    expect(world.harness().killed()).toBe(true);
  });

  /**
   * TEST_SCENARIO: An env change lands on an idle runtime while a client call
   * that is not a prompt, such as ACP initialize or an e2e control call,
   * waits for the harness's answer. The recycle would fail that call, so it
   * waits for the answer, and recycles at once when it comes.
   */
  it("should recycle when the harness answers the last call in flight", () => {
    const world = createWorld();
    const client = world.connect();
    client.send(frames.initialize(1));

    world.runtime.refreshEnv({ force: false });
    expect(world.harness().killed()).toBe(false);

    world.harness().replyTo("initialize", { agentCapabilities: {} });

    expect(client.reply(1)).toMatchObject({
      result: { agentCapabilities: {} },
    });
    expect(world.harness().killed()).toBe(true);
  });

  /**
   * TEST_SCENARIO: A call in flight that the harness never answers holds an
   * env change back for a bounded time only, ten seconds, so a value-only
   * change that is never forced still lands, and the call is then answered
   * with the recycle's reason.
   */
  it("should recycle after the bound when a call in flight is never answered", () => {
    vi.useFakeTimers();
    const world = createWorld();
    const client = world.connect();
    client.send(frames.initialize(1));

    world.runtime.refreshEnv({ force: false });
    vi.advanceTimersByTime(9_999);
    expect(world.harness().killed()).toBe(false);

    vi.advanceTimersByTime(1);

    expect(world.harness().killed()).toBe(true);
    expect(client.reply(1)).toMatchObject({
      error: { message: "agent recycled for env change" },
    });
  });

  /**
   * TEST_SCENARIO: An env change lands while a prompt waits behind a running
   * turn, its sender gone, on a harness that cannot close sessions. The
   * waiting prompt still runs once the turn ahead ends, so the runtime stays
   * busy until that second turn ends too; no session is closed then, so the
   * end of the last turn is the idle edge.
   */
  it("should recycle once a queued prompt whose sender left has run, on a harness without session close", () => {
    const world = createWorld();
    const client = world.connect();
    client.send(frames.initialize(1));
    world.harness().replyTo("initialize", { agentCapabilities: {} });
    client.send(frames.newSession(2));
    world.harness().replyTo("session/new", { sessionId: SESSION });
    client.send(frames.prompt(3, SESSION, "first"));
    client.send(frames.prompt(4, SESSION, "second"));
    client.disconnect();
    world.harness().replyTo("session/prompt", { stopReason: "end_turn" });

    world.runtime.refreshEnv({ force: false });
    expect(world.harness().killed()).toBe(false);

    world.harness().replyTo("session/prompt", { stopReason: "end_turn" });

    expect(world.harness().killed()).toBe(true);
  });

  /**
   * TEST_SCENARIO: An env change lands mid-turn and the turn never ends — a
   * stuck tool call, an endless loop. Without a bound, a revoked credential
   * would stay live for as long as the turn runs. A forced refresh waits a
   * grace period for the work to drain, then recycles anyway and tells the
   * connected clients why.
   */
  it("should force the recycle after the grace period when work never drains", () => {
    vi.useFakeTimers();

    const world = createWorld({ envForceRecycleMs: 60_000 });
    const client = world.connect();
    client.send(frames.initialize(1));
    world.harness().replyTo("initialize");
    client.send(frames.newSession(2));
    world.harness().replyTo("session/new", { sessionId: "s1" });
    client.send(frames.prompt(3, "s1", "run forever"));

    world.runtime.refreshEnv({ force: true });

    expect(world.harness().killed()).toBe(false);

    vi.advanceTimersByTime(60_000);

    expect(world.harness().killed()).toBe(true);
    expect(client.closes[0]).toMatchObject({
      code: 1011,
      reason: "agent recycled for env change",
    });
  });

  /**
   * TEST_SCENARIO: A value-only env change is never forced, so it waits for
   * as long as anything keeps the runtime busy. Its log line is then the
   * only record of why the harness still runs on the old env, and it names
   * every kind of work that holds the recycle back, queued prompts and
   * session settings among them, not only the running turns.
   */
  it("should name queued prompts and waiting settings when it defers a recycle", () => {
    const logs: string[] = [];
    const world = createWorld({ log: (msg) => logs.push(msg) });
    const client = world.connect();
    client.send(frames.newSession(1));
    world.harness().replyTo("session/new", { sessionId: SESSION });
    client.send(frames.prompt(2, SESSION, "first"));
    client.send(frames.prompt(3, SESSION, "second"));
    client.send({
      jsonrpc: "2.0",
      id: 4,
      method: "session/set_mode",
      params: { sessionId: SESSION, modeId: "plan" },
    });

    world.runtime.refreshEnv({ force: false });

    const deferred = logs.filter((line) =>
      line.startsWith("env recycle deferred"),
    );
    expect(deferred).toHaveLength(1);
    expect(deferred[0]).toContain("1 queued prompt(s)");
    expect(deferred[0]).toContain("0 steer(s) in flight");
    expect(deferred[0]).toContain("1 session setting(s) not yet applied");
  });

  /**
   * TEST_SCENARIO: A recycle closes every client's connection, but a prompt
   * the client sent just before can still arrive while the socket closes.
   * Nothing would run it: the harness it was meant for is gone, and its
   * sender cannot see an answer. Queued, it would keep the runtime busy for
   * good, so a later value-only env change, which waits for an idle runtime,
   * would never reach the next harness. The runtime takes nothing from a
   * connection it has closed.
   */
  it("should drop a prompt that arrives on a connection the recycle closed", () => {
    const world = createWorld();
    const client = world.connect();
    client.send(frames.newSession(1));
    world.harness().replyTo("session/new", { sessionId: SESSION });
    world.runtime.refreshEnv({ force: false });
    expect(client.isOpen()).toBe(false);

    client.send(frames.prompt(2, SESSION, "sent before the close arrived"));

    expect(world.runtime.status().idle).toBe(true);
    world.connect().send(frames.initialize(3));
    world.harness().replyTo("initialize", { agentCapabilities: {} });
    world.runtime.refreshEnv({ force: false });
    expect(world.harnessCount()).toBe(2);
    expect(world.harness().killed()).toBe(true);
  });

  /**
   * TEST_SCENARIO: On a real WebSocket, `channel.close` starts the close
   * handshake and `onClose` fires asynchronously later. A prompt already in
   * flight can reach `onMessage` during that window, before `detach` runs.
   * Teardown drops channel membership synchronously, so the runtime drops the
   * late prompt and stays idle even while `onClose` is still pending, and
   * stays idle once `onClose` fires.
   */
  it("should drop a prompt that arrives after a recycle closes the socket before onClose fires", () => {
    const world = createWorld();
    const client = world.connect({ deferClose: true });
    client.send(frames.newSession(1));
    world.harness().replyTo("session/new", { sessionId: SESSION });

    world.runtime.refreshEnv({ force: false });
    expect(client.isOpen()).toBe(false);

    client.send(frames.prompt(2, SESSION, "sent before onClose fired"));

    expect(world.runtime.status().idle).toBe(true);
    client.finishClose();
    expect(world.runtime.status().idle).toBe(true);

    world.connect().send(frames.initialize(3));
    world.harness().replyTo("initialize", { agentCapabilities: {} });
    world.runtime.refreshEnv({ force: false });
    expect(world.harnessCount()).toBe(2);
    expect(world.harness().killed()).toBe(true);
  });

  /**
   * TEST_SCENARIO: Several harnesses can share one client socket, and another
   * harness's recycle closes it. A frame that still arrives for this harness
   * belongs to work this harness runs, so it is handled: only a connection
   * this runtime let go has its late frames dropped.
   */
  it("should handle a frame on a shared socket that another harness closed", () => {
    const world = createWorld();
    const { client, channel } = createClient();
    world.runtime.attach({ ...channel, isOpen: () => false });
    client.send(frames.newSession(1));
    world.harness().replyTo("session/new", { sessionId: SESSION });

    client.send(frames.prompt(2, SESSION, "still mine"));

    expect(world.harness().received("session/prompt")).toHaveLength(1);
  });
});
