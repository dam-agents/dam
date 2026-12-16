import { describe, expect, it } from "vitest";
import { createPlatformMcpEntryStore } from "../../../infrastructure/platform-mcp-entry-store.js";
import { createSessionTokenCache } from "../../../infrastructure/session-tokens.js";
import {
  createSessionMetadata,
  createWorld,
  frames,
  memoryDocumentBackend,
  type Frame,
} from "./acp-world.js";

/**
 * TEST_OVERVIEW: the Session token on the MCP entries a Session carries.
 *
 * Every Connection's entry of a Session's session/new or session/load carries
 * the Session token, which the runtime asks the api-server for, and the
 * platform's entry carries the plain Session reference. A harness reads an
 * entry's headers once per Session, so the frame that carries them waits for
 * the token, and every frame sent to the harness after it waits behind it, in
 * the order it was sent. A token already known is not asked for again. When
 * the api-server cannot give one, the frame goes on without it: the
 * Connection's calls then act for nobody, and the platform's entry still
 * names the Session.
 */

const SESSION = "sess-1";

function tokenWorld(issue: (ref: string) => Promise<string>) {
  const entries = createPlatformMcpEntryStore(memoryDocumentBackend());
  entries.set([
    {
      name: "github",
      url: "https://api.githubcopilot.com/mcp",
      carriesSessionToken: true,
    },
    { name: "platform-outbound", url: "http://hs/mcp" },
  ]);
  const asked: string[] = [];
  const tokens = createSessionTokenCache({
    issue: (ref) => {
      asked.push(ref);
      return issue(ref);
    },
    timeoutMs: 1_000,
  });
  const metadata = createSessionMetadata().store;
  const world = createWorld({
    sessionMetadata: metadata,
    sessionMcpServers: (ref) =>
      entries.sessionServers(ref, tokens.tokenOf(ref)),
    sessionMcpServersPending: (ref) => tokens.pending(ref),
  });
  return { world, asked, metadata };
}

const headersOf = (frame: Frame | undefined, name: string) =>
  (
    (frame?.params as { mcpServers?: { name: string; headers: unknown }[] })
      ?.mcpServers ?? []
  ).find((server) => server.name === name)?.headers;

function deferred() {
  let resolve: (token: string) => void = () => {};
  let reject: (err: Error) => void = () => {};
  const promise = new Promise<string>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("acp-runtime: the Session token on a Session's MCP entries", () => {
  /**
   * TEST_SCENARIO: a chat opens a Session while the api-server has not yet
   * answered for its token. The harness gets no session/new until it does,
   * and a session/list sent meanwhile reaches it after the session/new. The
   * Connection's entry then carries the token, and the platform's the ref.
   */
  it("holds session/new, and every frame after it, until the token comes", async () => {
    const answer = deferred();
    const { world, asked, metadata } = tokenWorld(() => answer.promise);
    const client = world.connect({ viewer: false });
    client.send(frames.newSession(1));
    client.send(frames.listSessions(2));
    expect(world.harness().receivedMethods()).toEqual([]);

    answer.resolve("signed-for-the-session");
    await expect
      .poll(() => world.harness().receivedMethods())
      .toEqual(["session/new", "session/list"]);
    const opened = world.harness().received("session/new")[0];
    expect(headersOf(opened, "github")).toEqual([
      { name: "x-platform-session-token", value: "signed-for-the-session" },
    ]);
    expect(headersOf(opened, "platform-outbound")).toEqual([
      { name: "x-platform-session-ref", value: asked[0] },
    ]);

    world.harness().replyTo("session/new", { sessionId: SESSION });
    expect(metadata.get(SESSION)?.meta.ref).toBe(asked[0]);
  });

  /**
   * TEST_SCENARIO: the harness loses the Session's process mid-turn, and the
   * next prompt loads the Session back into it. Its token is already known,
   * so the load goes out at once with it, the api-server is not asked again,
   * and the prompt follows once the harness answers the load.
   */
  it("loads a Session back with its known token without asking again", async () => {
    const { world, asked } = tokenWorld(async (ref) => `token-of-${ref}`);
    const client = world.connect({ viewer: false });
    client.send(frames.newSession(1));
    await expect
      .poll(() => world.harness().receivedMethods())
      .toEqual(["session/new"]);
    world.harness().replyTo("session/new", { sessionId: SESSION });
    const ref = asked[0]!;

    client.send(frames.prompt(2, SESSION, "first"));
    const [first] = world.harness().received("session/prompt");
    world.harness().emit({
      jsonrpc: "2.0",
      id: first?.id,
      error: {
        code: -32603,
        message:
          "Internal error: The Claude Agent process exited unexpectedly. Please start a new session.",
      },
    });
    client.send(frames.prompt(3, SESSION, "second"));
    const loads = world.harness().received("session/load");
    expect(loads).toHaveLength(1);
    expect(headersOf(loads[0], "github")).toEqual([
      { name: "x-platform-session-token", value: `token-of-${ref}` },
    ]);
    expect(asked).toEqual([ref]);
    world.harness().replyToSession("session/load", SESSION, {
      sessionId: SESSION,
    });
    expect(world.harness().received("session/prompt")).toHaveLength(2);
  });

  /**
   * TEST_SCENARIO: the api-server refuses the token. The session/new goes on
   * without one: the Connection's entry carries no session header, never the
   * plain reference, and the platform's entry still names the Session.
   */
  it("opens the Session without a token when the api-server gives none", async () => {
    const { world, asked } = tokenWorld(async () => {
      throw new Error("not found");
    });
    const client = world.connect({ viewer: false });
    client.send(frames.newSession(1));
    await expect
      .poll(() => world.harness().receivedMethods())
      .toEqual(["session/new"]);
    const opened = world.harness().received("session/new")[0];
    expect(headersOf(opened, "github")).toEqual([]);
    expect(headersOf(opened, "platform-outbound")).toEqual([
      { name: "x-platform-session-ref", value: asked[0] },
    ]);
  });
});
