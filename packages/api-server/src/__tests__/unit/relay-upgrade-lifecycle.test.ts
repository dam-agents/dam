// TEST_OVERVIEW: An admitted relay socket lives only as long as the credential that opened it. A session token expires, and the relay then closes the socket instead of keeping a shell open past it. A request that cannot even be parsed into a URL closes its socket and ends the upgrade quietly, without leaving the server with a rejection it never handled.
import { describe, expect, it } from "vitest";
import type { IncomingMessage } from "node:http";
import { PassThrough } from "node:stream";
import {
  createRelayAdmission,
  createUpgradeHandler,
  relayRoute,
  type RelayAdmission,
  type RelayActor,
} from "../../apps/api-server/agent-proxies/upgrade.js";

const request = (headers: IncomingMessage["headers"], url: string) =>
  ({ headers, url, socket: {} }) as IncomingMessage;

const acp = new URL("http://x/api/agents/bot/acp?token=t");

function admission(expiresAt: Date | undefined): RelayAdmission {
  return async () => ({
    ok: true,
    user: {
      sub: "alice",
      preferredUsername: "alice",
      scopes: ["agents:operate"],
      agentIds: "*",
    },
    surface: "ui",
    editor: null,
    attached: () => {},
    opened: () => {},
    watchKey: () => () => {},
    expiresAt,
  });
}

function relayTarget() {
  const actors: RelayActor[] = [];
  return {
    actors,
    handleUpgrade: (
      _req: IncomingMessage,
      _socket: unknown,
      _head: Buffer,
      _agentId: string,
      actor: RelayActor,
    ) => {
      actors.push(actor);
    },
  };
}

const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("the lifetime of a relay socket", () => {
  // TEST_SCENARIO: a session token that expires in a moment opens a relay socket. The relay runs, and once the token expires the socket is closed, so a shell never outlives the credential that opened it.
  it("closes the socket when the token expires", async () => {
    const socket = new PassThrough();
    const target = relayTarget();
    await relayRoute(
      admission(new Date(Date.now() + 50)),
      target,
      "acp",
      "sessions",
    )(request({}, "/api/agents/bot/acp"), socket, Buffer.alloc(0), acp, {
      id: "bot",
    });
    expect(target.actors).toHaveLength(1);
    expect(socket.destroyed).toBe(false);
    await tick(120);
    expect(socket.destroyed).toBe(true);
  });

  // TEST_SCENARIO: a credential with nothing to expire waits on its key watch alone, so an admitted socket stays open and the relay takes it.
  it("keeps the socket open when the credential names no expiry", async () => {
    const socket = new PassThrough();
    const target = relayTarget();
    await relayRoute(admission(undefined), target, "acp", "sessions")(
      request({}, "/api/agents/bot/acp"),
      socket,
      Buffer.alloc(0),
      acp,
      { id: "bot" },
    );
    expect(target.actors).toHaveLength(1);
    await tick(120);
    expect(socket.destroyed).toBe(false);
  });

  // TEST_SCENARIO: admission reads the expiry of the token it verified, and the relay closes the socket on that expiry, so the two are one path and not a value the route invents.
  it("closes the socket an admitted token opened, at its own expiry", async () => {
    const socket = new PassThrough();
    const target = relayTarget();
    const at = new Date(Date.now() + 60);
    await relayRoute(
      createRelayAdmission({
        authenticate: async () =>
          ({
            ok: true,
            principal: {
              user: {
                sub: "alice",
                preferredUsername: "alice",
                scopes: ["agents:operate"],
                agentIds: "*",
              },
              azp: "platform-ui",
              roles: [],
              expiresAt: at,
            },
          }) as never,
        standingOf: async () => ({ role: "owner" }),
        editorSockets: { track: () => {}, close: () => {} },
        isTermsAccepted: async () => true,
        surfaceAttribution: { uiClientId: "platform-ui", cliClientId: "cli" },
      }),
      target,
      "acp",
      "sessions",
    )(
      request({}, "/api/agents/bot/acp?token=t"),
      socket,
      Buffer.alloc(0),
      acp,
      {
        id: "bot",
      },
    );
    expect(target.actors).toHaveLength(1);
    expect(socket.destroyed).toBe(false);
    await tick(150);
    expect(socket.destroyed).toBe(true);
  });

  // TEST_SCENARIO: a Host header that is not a host name cannot build the request URL. The upgrade closes its socket, resolves, and never reaches a route, so the server handles no rejection that nothing awaits.
  it("ends an upgrade whose Host header cannot make a URL", async () => {
    const socket = new PassThrough();
    const dispatched: string[] = [];
    const handler = createUpgradeHandler({
      "/api/agents/:id/acp": () => {
        dispatched.push("acp");
      },
    });
    await expect(
      handler(
        request({ host: "a b" }, "/api/agents/bot/acp"),
        socket,
        Buffer.alloc(0),
      ),
    ).resolves.toBeUndefined();
    expect(dispatched).toEqual([]);
    expect(socket.destroyed).toBe(true);
  });
});
