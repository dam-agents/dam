// TEST_OVERVIEW: An admitted relay socket lasts as long as the person's access to the Agent, not as long as one session token. The relay asks again, while the socket lives, whether the owner may still act and whether the caller still owns or edits that Agent, and closes the socket on a no. A session token that expires renews nothing in the socket, and a client that cannot renew one inside it keeps its shell. A request that cannot be parsed into a URL closes its socket quietly, without a rejection nothing awaits.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { IncomingMessage } from "node:http";
import type { AgentPermission } from "api-server-api";
import { PassThrough } from "node:stream";
import {
  createRelayAdmission,
  createUpgradeHandler,
  relayRoute,
  type RelayAdmission,
  type RelayActor,
  type RelayAdmissionDeps,
  type RelayStanding,
} from "../../apps/api-server/agent-proxies/upgrade.js";

const request = (headers: IncomingMessage["headers"], url: string) =>
  ({ headers, url, socket: {} }) as IncomingMessage;

const acp = new URL("http://x/api/agents/bot/acp?token=t");

const RELAY = { kind: "acp", permission: "sessions" } as const;

function realAdmission(
  opts: {
    standing?: () => Promise<RelayStanding | null>;
    ownerMayAct?: () => Promise<boolean>;
    expiresAt?: Date;
  } = {},
): RelayAdmission {
  const deps: RelayAdmissionDeps = {
    authenticate: async () =>
      ({
        ok: true,
        principal: {
          user: {
            sub: "alice",
            preferredUsername: "alice",
            holder: { kind: "person" },
            agentIds: "*",
          },
          azp: "platform-ui",
          roles: [],
          ...(opts.expiresAt === undefined
            ? {}
            : { expiresAt: opts.expiresAt }),
        },
      }) as never,
    standingOf: opts.standing ?? (async () => ({ role: "owner" })),
    editorSockets: { track: () => {}, close: () => {} },
    isTermsAccepted: async () => true,
    surfaceAttribution: { uiClientId: "platform-ui", cliClientId: "cli" },
    ...(opts.ownerMayAct === undefined
      ? {}
      : { ownerMayAct: opts.ownerMayAct }),
  };
  return createRelayAdmission(deps);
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

const RECHECK_MS = 60_000;

async function open(
  admissionOf: RelayAdmission,
  socket: PassThrough,
  target = relayTarget(),
) {
  await relayRoute(admissionOf, target, RELAY.kind, RELAY.permission)(
    request({}, "/api/agents/bot/acp"),
    socket,
    Buffer.alloc(0),
    acp,
    {
      id: "bot",
    },
  );
  return target;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("the lifetime of a relay socket", () => {
  // TEST_SCENARIO: the owner's standing holds for as long as the socket lives, and the session token behind it expires after five minutes. The socket stays open: the token is how the caller was admitted, not a bound on the shell the CLI holds one credential for.
  it("keeps a socket open past the expiry of the token that opened it", async () => {
    vi.useFakeTimers();
    const socket = new PassThrough();
    const target = await open(
      realAdmission({ expiresAt: new Date(Date.now() + 60_000) }),
      socket,
    );
    expect(target.actors).toHaveLength(1);
    vi.advanceTimersByTime(30 * RECHECK_MS);
    await vi.advanceTimersByTimeAsync(0);
    expect(socket.destroyed).toBe(false);
  });

  // TEST_SCENARIO: the owner is disabled at the identity provider while a shell is open. The recheck answers no and the socket closes, so the shell does not outlive the person's access.
  it("closes the socket when the owner may no longer act", async () => {
    vi.useFakeTimers();
    const socket = new PassThrough();
    let mayAct = true;
    await open(realAdmission({ ownerMayAct: async () => mayAct }), socket);
    expect(socket.destroyed).toBe(false);
    mayAct = false;
    vi.advanceTimersByTime(RECHECK_MS);
    await vi.advanceTimersByTimeAsync(0);
    expect(socket.destroyed).toBe(true);
  });

  // TEST_SCENARIO: the owner stops owning the Agent and stands on it as an editor instead. The socket was admitted as the owner, and everything behind it treats the caller as the owner, so it closes rather than carrying owner-level calls under editor standing.
  it("closes a socket admitted as the owner when the caller is only an editor now", async () => {
    vi.useFakeTimers();
    let standing: RelayStanding | null = { role: "owner" };
    const socket = new PassThrough();
    await open(realAdmission({ standing: async () => standing }), socket);
    standing = {
      role: "editor",
      email: "ed@example.com",
      ownerSub: "owner",
      permissions: ["sessions"],
    };
    vi.advanceTimersByTime(RECHECK_MS);
    await vi.advanceTimersByTimeAsync(0);
    expect(socket.destroyed).toBe(true);
  });

  // TEST_SCENARIO: an Agent Editor loses the permission the relay needs, or the owner takes them off the list. The recheck asks for both again and closes the socket.
  it("closes the socket when the caller no longer stands where the relay needs", async () => {
    vi.useFakeTimers();
    const socket = new PassThrough();
    let standing: RelayStanding | null = {
      role: "editor",
      email: "ed@example.com",
      ownerSub: "owner",
      permissions: ["sessions"],
    };
    await open(realAdmission({ standing: async () => standing }), socket);
    standing = null;
    vi.advanceTimersByTime(RECHECK_MS);
    await vi.advanceTimersByTimeAsync(0);
    expect(socket.destroyed).toBe(true);
  });

  // TEST_SCENARIO: an editor keeps their place but loses the one permission this relay needs, so the socket closes while another relay they may still use does not.
  it("closes the socket when the permission the relay needs is gone", async () => {
    vi.useFakeTimers();
    const socket = new PassThrough();
    let permissions: AgentPermission[] = ["sessions"];
    await open(
      realAdmission({
        standing: async () => ({
          role: "editor",
          email: "ed@example.com",
          ownerSub: "owner",
          permissions,
        }),
      }),
      socket,
    );
    permissions = ["terminal"];
    vi.advanceTimersByTime(RECHECK_MS);
    await vi.advanceTimersByTimeAsync(0);
    expect(socket.destroyed).toBe(true);
  });

  // TEST_SCENARIO: the standing read fails, as a store blip or an identity provider that cannot answer does. A live shell is not closed for a failed read, the next recheck asks again, and the no it then answers closes the socket.
  it("retries a recheck that cannot read the standing, and closes on the no after it", async () => {
    vi.useFakeTimers();
    const socket = new PassThrough();
    let reads = 0;
    await open(
      realAdmission({
        standing: async () => {
          reads += 1;
          if (reads === 1) return { role: "owner" };
          if (reads === 2) throw new Error("store down");
          return null;
        },
      }),
      socket,
    );
    vi.advanceTimersByTime(RECHECK_MS);
    await vi.advanceTimersByTimeAsync(0);
    expect(reads).toBe(2);
    expect(socket.destroyed).toBe(false);
    vi.advanceTimersByTime(RECHECK_MS);
    await vi.advanceTimersByTimeAsync(0);
    expect(reads).toBe(3);
    expect(socket.destroyed).toBe(true);
  });

  // TEST_SCENARIO: the socket is gone before admission finishes. No recheck is armed for it, so a closed relay starts no standing read.
  it("arms no recheck for a socket that closed before admission finished", async () => {
    vi.useFakeTimers();
    const socket = new PassThrough();
    let release = () => {};
    const admitted = new Promise<void>((r) => {
      release = r;
    });
    let reads = 0;
    const route = relayRoute(
      async () => {
        await admitted;
        return {
          ok: true as const,
          user: {
            sub: "alice",
            preferredUsername: "alice",
            holder: { kind: "person" as const },
            agentIds: "*" as const,
          },
          surface: "ui",
          editor: null,
          attached: () => {},
          opened: () => {},
          watchKey: () => () => {},
          stillAllowed: async () => {
            reads += 1;
            return true;
          },
        };
      },
      relayTarget(),
      RELAY.kind,
      RELAY.permission,
    );
    const handled = route(
      request({}, "/api/agents/bot/acp"),
      socket,
      Buffer.alloc(0),
      acp,
      { id: "bot" },
    );
    socket.destroy();
    release();
    await handled;
    vi.advanceTimersByTime(3 * RECHECK_MS);
    await vi.advanceTimersByTimeAsync(0);
    expect(reads).toBe(0);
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
