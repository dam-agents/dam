// TEST_OVERVIEW: An admitted relay socket lasts as long as the person's access to the Agent, not as long as one session token. The relay asks again, while the socket lives, whether the owner may still act and whether the one decision still allows the caller the relay's permission on that Agent, through the same role, and closes the socket on a no. It asks every minute, and at once when who may reach the Agent changes. Only the owner's socket marks sessions seen. A session token that expires renews nothing in the socket, and a client that cannot renew one inside it keeps its shell. A request that cannot be parsed into a URL closes its socket quietly, without a rejection nothing awaits.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { IncomingMessage } from "node:http";
import { PassThrough } from "node:stream";
import {
  createRelayAdmission,
  createUpgradeHandler,
  relayRoute,
  type RelayAdmission,
  type RelayActor,
  type RelayAdmissionDeps,
} from "../../apps/api-server/agent-proxies/upgrade.js";
import type { AccessChanges } from "../../apps/api-server/agent-proxies/access-changes.js";
import {
  signedIn,
  verified,
  noAccessChanges,
  worldEnforcement,
  type AccessWorld,
} from "../helpers/caller-context.js";

const request = (headers: IncomingMessage["headers"], url: string) =>
  ({ headers, url, socket: {} }) as IncomingMessage;

const acp = new URL("http://x/api/agents/bot/acp?token=t");

const RELAY = { kind: "acp", permission: "sessions:manage" } as const;

const ALICE = signedIn("alice", { email: "alice@example.com" });

function realAdmission(
  opts: {
    world?: AccessWorld;
    ownerMayAct?: () => Promise<boolean>;
    expiresAt?: Date;
    accessChanges?: AccessChanges;
  } = {},
): RelayAdmission {
  const deps: RelayAdmissionDeps = {
    authenticate: async () => ({
      ok: true,
      principal: {
        ...verified(ALICE),
        ...(opts.expiresAt === undefined ? {} : { expiresAt: opts.expiresAt }),
      },
    }),
    ...worldEnforcement("alice", opts.world),
    accessChanges: opts.accessChanges ?? noAccessChanges,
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

/* UNIT_BOUNDARY_DESCRIPTION: an access change watch the test drives: `change` reports a change to one Agent, as the bus would, and `watching` counts the sockets that watch it. */
function watchedChanges() {
  const watchers = new Map<string, Set<() => void>>();
  return {
    watch(agentId: string, onChange: () => void) {
      const forAgent = watchers.get(agentId) ?? new Set<() => void>();
      forAgent.add(onChange);
      watchers.set(agentId, forAgent);
      return () => {
        forAgent.delete(onChange);
      };
    },
    close() {},
    change(agentId: string) {
      for (const onChange of watchers.get(agentId) ?? []) onChange();
    },
    watching: (agentId: string) => watchers.get(agentId)?.size ?? 0,
  };
}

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
  // TEST_SCENARIO: the owner's access holds for as long as the socket lives, and the session token behind it expires after five minutes. The socket stays open: the token is how the caller was admitted, not a bound on the shell the CLI holds one credential for.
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

  // TEST_SCENARIO: the owner gives the Agent to someone else and stays on its Editor List. The recheck now decides through the editor role, so the socket closes rather than carry on with what it was admitted as the owner, such as marking the new owner's sessions seen; the client opens it again as an editor.
  it("closes a socket admitted as the owner when the caller is only an editor now", async () => {
    vi.useFakeTimers();
    let owner = "alice";
    const socket = new PassThrough();
    await open(
      realAdmission({
        world: {
          ownerOf: () => owner,
          editors: { bot: ["alice@example.com"] },
        },
      }),
      socket,
    );
    expect(socket.destroyed).toBe(false);
    owner = "owner";
    vi.advanceTimersByTime(RECHECK_MS);
    await vi.advanceTimersByTimeAsync(0);
    expect(socket.destroyed).toBe(true);
  });

  // TEST_SCENARIO: the owner takes an editor off the Editor List while the editor's chat is open. The change re-decides the socket at once, without waiting for the minute's recheck, and the socket closes.
  it("closes an editor's socket as soon as the owner takes them off", async () => {
    vi.useFakeTimers();
    const changes = watchedChanges();
    const editors = { bot: ["alice@example.com"] };
    const socket = new PassThrough();
    await open(
      realAdmission({
        world: { ownerOf: () => "owner", editors },
        accessChanges: changes,
      }),
      socket,
    );
    expect(socket.destroyed).toBe(false);
    editors.bot = [];
    changes.change("bot");
    await vi.advanceTimersByTimeAsync(0);
    expect(socket.destroyed).toBe(true);
  });

  // TEST_SCENARIO: a change to another Agent's Editor List, or one that leaves the editor on the list, keeps the editor's socket open, and closing the socket stops watching.
  it("keeps a socket open through a change that still allows it", async () => {
    vi.useFakeTimers();
    const changes = watchedChanges();
    const socket = new PassThrough();
    await open(
      realAdmission({
        world: {
          ownerOf: () => "owner",
          editors: { bot: ["alice@example.com"] },
        },
        accessChanges: changes,
      }),
      socket,
    );
    changes.change("other");
    changes.change("bot");
    await vi.advanceTimersByTimeAsync(0);
    expect(socket.destroyed).toBe(false);
    expect(changes.watching("bot")).toBe(1);
    socket.destroy();
    await vi.advanceTimersByTimeAsync(0);
    expect(changes.watching("bot")).toBe(0);
  });

  // TEST_SCENARIO: read state is the owner's: the owner's socket marks sessions seen, and an editor's does not, so the owner still finds what the editor read unread.
  it("marks sessions seen only for the owner", async () => {
    const asOwner = await open(realAdmission(), new PassThrough());
    const asEditor = await open(
      realAdmission({
        world: {
          ownerOf: () => "owner",
          editors: { bot: ["alice@example.com"] },
        },
      }),
      new PassThrough(),
    );
    expect(asOwner.actors.map((a) => a.marksSeen)).toEqual([true]);
    expect(asEditor.actors.map((a) => a.marksSeen)).toEqual([false]);
  });

  // TEST_SCENARIO: the Agent is deleted while the socket is open. The recheck finds no Agent to decide on and closes the socket.
  it("closes the socket when the Agent is gone", async () => {
    vi.useFakeTimers();
    let exists = true;
    const socket = new PassThrough();
    await open(
      realAdmission({ world: { ownerOf: () => (exists ? "alice" : null) } }),
      socket,
    );
    exists = false;
    vi.advanceTimersByTime(RECHECK_MS);
    await vi.advanceTimersByTimeAsync(0);
    expect(socket.destroyed).toBe(true);
  });

  // TEST_SCENARIO: the read behind the decision fails, as a store blip does. A decision that cannot be made is no decision to keep the socket, so the recheck closes it like a refusal, and the client connects again.
  it("closes the socket when a recheck cannot read the Agent", async () => {
    vi.useFakeTimers();
    const socket = new PassThrough();
    let unreadable = false;
    let reads = 0;
    await open(
      realAdmission({
        world: {
          ownerOf: () => {
            reads += 1;
            if (unreadable) throw new Error("store down");
            return "alice";
          },
        },
      }),
      socket,
    );
    const admitted = reads;
    unreadable = true;
    vi.advanceTimersByTime(RECHECK_MS);
    await vi.advanceTimersByTimeAsync(0);
    expect(reads).toBeGreaterThan(admitted);
    expect(socket.destroyed).toBe(true);
  });

  // TEST_SCENARIO: the socket is gone before admission finishes. No recheck is armed for it, so a closed relay starts no decision.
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
          caller: ALICE,
          roles: [],
          surface: "ui",
          mayCall: () => true,
          marksSeen: true,
          attached: () => {},
          watchKey: () => () => {},
          watchAccess: () => () => {},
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
