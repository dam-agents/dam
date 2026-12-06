// TEST_OVERVIEW: the ACP relay records whom each Agent acts for in each Session, for the tool-access policy: the person signed in on the socket, with the realm roles of their sign-in, while their prompt's turn is open, and anyone who steers that Session meanwhile. Only frames the relay itself stamps count, so a Sender the client claims never lands in the record, and a prompt the platform makes adds no one. The prompt's response, seen on the way back, closes the turn, and a turn whose end the relay never sees expires.
import { STEER_METHOD } from "api-server-api";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer, type Server } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import type { AgentsRepository } from "../../modules/agents/infrastructure/agents-repository.js";
import type { ApprovalsRelayService } from "../../modules/approvals/compose.js";
import type { SessionPresence } from "../../apps/api-server/agent-proxies/session-presence.js";
import {
  createRelayAdmission,
  relayRoute,
  type RelayActor,
} from "../../apps/api-server/agent-proxies/upgrade.js";
import type { IncomingMessage } from "node:http";
import { PassThrough } from "node:stream";
import { createActingFor } from "../../modules/tool-policy/domain/acting-for.js";
import {
  agentKeyCaller,
  noAccessChanges,
  signedIn,
  userKeyCaller,
  verified,
  worldEnforcement,
} from "../helpers/caller-context.js";

const runtime = vi.hoisted(() => ({ port: 0 }));

vi.mock("../../modules/agents/infrastructure/k8s.js", async (original) => ({
  ...(await original<object>()),
  agentServiceAddress: () => `127.0.0.1:${String(runtime.port)}`,
}));

const { createAcpRelay } =
  await import("../../apps/api-server/agent-proxies/acp-relay.js");

const repo = {
  resolveIdentity: async (agentId: string) => ({ owner: "alice-sub", agentId }),
  ensureReady: async () => {},
  peekCached: () => null,
  patchAnnotation: async () => {},
} as unknown as AgentsRepository;

const approvals = {
  subscribeFrameInjects: () => () => {},
  resolveAcpNativeFromInSession: async () => {},
} as unknown as ApprovalsRelayService;

const presence = { acquire: () => () => {} } as unknown as SessionPresence;

type Person = Pick<RelayActor, "sub" | "username" | "roles" | "email">;

const alice: Person = {
  sub: "alice-sub",
  username: "alice",
  roles: ["developer"],
  email: "alice@platform.local",
};
const bob: Person = {
  sub: "bob-sub",
  username: "bob",
  roles: ["tester"],
  email: "bob@platform.local",
};

const closers: (() => void)[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) close();
});

async function listen(server: Server): Promise<number> {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  closers.push(() => server.close());
  return (server.address() as { port: number }).port;
}

async function world() {
  const upstream = createServer();
  const received: Record<string, unknown>[] = [];
  const agentSockets: WebSocket[] = [];
  const upstreamWss = new WebSocketServer({ server: upstream });
  upstreamWss.on("connection", (ws) => {
    agentSockets.push(ws);
    ws.on("message", (data) => {
      received.push(JSON.parse(String(data)) as Record<string, unknown>);
    });
  });
  closers.push(() => upstreamWss.close());
  runtime.port = await listen(upstream);

  const actingFor = createActingFor({ ttlMs: 60_000 });
  const relay = createAcpRelay(
    "ns",
    repo,
    approvals,
    presence,
    async () => null,
    undefined,
    actingFor,
  );
  let nextPerson: Person = alice;
  const front = createServer();
  front.on("upgrade", (req, socket, head) => {
    relay.handleUpgrade(req, socket, head, "agent-1", {
      ...nextPerson,
      surface: "ui",
      mayCall: () => true,
      marksSeen: true,
      attached: () => {},
    });
  });
  const port = await listen(front);

  async function signIn(person: Person) {
    nextPerson = person;
    const before = agentSockets.length;
    const client = new WebSocket(`ws://127.0.0.1:${String(port)}/`);
    closers.push(() => client.terminate());
    await new Promise<void>((res, rej) => {
      client.once("open", res);
      client.once("error", rej);
    });
    await vi.waitFor(() => expect(agentSockets.length).toBe(before + 1));
    const agent = agentSockets[before]!;
    return {
      send: (frame: object) => client.send(JSON.stringify(frame)),
      answer: (frame: object) => agent.send(JSON.stringify(frame)),
    };
  }

  return {
    signIn,
    actingFor,
    received: async (count: number) => {
      await vi.waitFor(() => expect(received).toHaveLength(count));
      return received;
    },
    people: (sessionId = "s1") =>
      actingFor
        .of("agent-1", sessionId)
        .map((p) => p.username)
        .sort(),
  };
}

const prompt = (id: number, sessionId: string, extra: object = {}) => ({
  jsonrpc: "2.0",
  id,
  method: "session/prompt",
  params: {
    sessionId,
    prompt: [{ type: "text", text: "close #1" }],
    _meta: { platform: { promptId: `p${String(id)}`, ...extra } },
  },
});

describe("ACP relay: whom an Agent acts for", () => {
  // TEST_SCENARIO: Alice prompts the Agent; while her turn runs the Agent acts for her, named by her Keycloak username with the realm roles of her sign-in, and once the runtime answers the prompt it acts for no one.
  it("records the person whose turn is open until the prompt is answered", async () => {
    const w = await world();
    const a = await w.signIn(alice);
    a.send(prompt(3, "s1"));
    await w.received(1);
    expect(w.actingFor.of("agent-1", "s1")).toEqual([
      { sub: "alice-sub", username: "alice", roles: ["developer"] },
    ]);
    a.answer({ jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } });
    await vi.waitFor(() => expect(w.people()).toEqual([]));
  });

  // TEST_SCENARIO: Bob's browser claims Alice sent his prompt; the record must name Bob, who is signed in, with his own roles, or he would get Alice's.
  it("ignores a Sender the client claims", async () => {
    const w = await world();
    const b = await w.signIn(bob);
    b.send(
      prompt(4, "s1", {
        sender: { sub: "alice-sub", email: "alice@platform.local" },
      }),
    );
    await w.received(1);
    expect(w.actingFor.of("agent-1", "s1")).toEqual([
      { sub: "bob-sub", username: "bob", roles: ["tester"] },
    ]);
  });

  // TEST_SCENARIO: Alice's turn runs and Bob steers the same Session; the Agent now acts for both, and the answer to Alice's prompt ends the turn for both.
  it("adds a person who steers an open turn", async () => {
    const w = await world();
    const a = await w.signIn(alice);
    a.send(prompt(5, "s1"));
    const b = await w.signIn(bob);
    b.send({
      jsonrpc: "2.0",
      id: 6,
      method: STEER_METHOD,
      params: {
        sessionId: "s1",
        prompt: [{ type: "text", text: "and assign it to me" }],
      },
    });
    await w.received(2);
    expect(w.people()).toEqual(["alice", "bob"]);
    a.answer({ jsonrpc: "2.0", id: 5, result: { stopReason: "end_turn" } });
    await vi.waitFor(() => expect(w.people()).toEqual([]));
  });

  // TEST_SCENARIO: Alice and Bob each run a turn in their own Session of the same Agent; each Session acts for its own person only, and an answer to one turn leaves the other.
  it("keeps concurrent turns apart", async () => {
    const w = await world();
    const a = await w.signIn(alice);
    const b = await w.signIn(bob);
    a.send(prompt(7, "s1"));
    b.send(prompt(7, "s2"));
    await w.received(2);
    expect(w.people("s1")).toEqual(["alice"]);
    expect(w.people("s2")).toEqual(["bob"]);
    b.answer({ jsonrpc: "2.0", id: 7, result: { stopReason: "end_turn" } });
    await vi.waitFor(() => expect(w.people("s2")).toEqual([]));
    expect(w.people("s1")).toEqual(["alice"]);
  });

  // TEST_SCENARIO: the platform's own prompt (initiator system) is no person's request, so it adds no one.
  it("adds no one for a prompt the platform makes", async () => {
    const w = await world();
    const a = await w.signIn(alice);
    a.send(prompt(8, "s1", { initiator: "system" }));
    await w.received(1);
    expect(w.people()).toEqual([]);
  });
});

describe("acting-for: a turn whose end the relay never sees", () => {
  // TEST_SCENARIO: Alice's socket closes mid-turn, so the answer never passes the relay; her entry stays until the time limit drops it.
  it("expires after the time limit", () => {
    let at = 0;
    const actingFor = createActingFor({ ttlMs: 1000, now: () => at });
    actingFor.promptRelayed("agent-1", "1:3", "s1", {
      sub: "alice-sub",
      username: "alice",
      roles: ["developer"],
    });
    at = 999;
    expect(actingFor.of("agent-1", "s1")).toHaveLength(1);
    at = 1000;
    expect(actingFor.of("agent-1", "s1")).toEqual([]);
  });
});

describe("the person the relay records", () => {
  // TEST_SCENARIO: Alice signs in with a Keycloak token whose realm roles say she is a developer; the relay's actor carries her username and those roles from the verified token, so the record never takes roles from anything the client sends.
  it("takes the username and realm roles of the verified sign-in", async () => {
    const actors: RelayActor[] = [];
    const admission = createRelayAdmission({
      authenticate: async () => ({
        ok: true,
        principal: {
          ...verified(signedIn("alice-sub")),
          roles: ["developer", "offline_access"],
          username: "alice",
        },
      }),
      ...worldEnforcement("alice-sub"),
      accessChanges: noAccessChanges,
      isTermsAccepted: async () => true,
      surfaceAttribution: { uiClientId: "platform-ui", cliClientId: "cli" },
    });
    const socket = new PassThrough();
    closers.push(() => socket.destroy());
    await relayRoute(
      admission,
      {
        handleUpgrade: (_req, _socket, _head, _agentId, actor) => {
          actors.push(actor);
        },
      },
      "acp",
      "sessions:manage",
    )(
      {
        headers: {},
        url: "/api/agents/agent-1/acp",
        socket: {},
      } as IncomingMessage,
      socket,
      Buffer.alloc(0),
      new URL("http://x/api/agents/agent-1/acp?token=t"),
      { id: "agent-1" },
    );
    expect(actors).toMatchObject([
      {
        sub: "alice-sub",
        username: "alice",
        roles: ["developer", "offline_access"],
      },
    ]);
  });

  // TEST_SCENARIO: A relay opened with an API key carries no sign-in, so no username and no realm roles; the person recorded is the user who answers for the key, as before the callers became principals, whether the key is the user's own or the key of a parent Agent, which may open its sub-agent's chat.
  it("names the user who answers for an API key, with no roles", async () => {
    const actors: RelayActor[] = [];
    for (const caller of [
      userKeyCaller(["sessions:manage"], "alice-sub"),
      agentKeyCaller("parent-1", [], {
        subAgents: ["sessions:manage"],
        ownerSub: "alice-sub",
      }),
    ]) {
      const admission = createRelayAdmission({
        authenticate: async () => ({ ok: true, principal: verified(caller) }),
        ...worldEnforcement("alice-sub", {
          parents: { "agent-1": "parent-1" },
        }),
        accessChanges: noAccessChanges,
        isTermsAccepted: async () => true,
        surfaceAttribution: { uiClientId: "platform-ui", cliClientId: "cli" },
      });
      const socket = new PassThrough();
      closers.push(() => socket.destroy());
      await relayRoute(
        admission,
        {
          handleUpgrade: (_req, _socket, _head, _agentId, actor) => {
            actors.push(actor);
          },
        },
        "acp",
        "sessions:manage",
      )(
        {
          headers: {},
          url: "/api/agents/agent-1/acp",
          socket: {},
        } as IncomingMessage,
        socket,
        Buffer.alloc(0),
        new URL("http://x/api/agents/agent-1/acp?token=t"),
        { id: "agent-1" },
      );
    }
    expect(actors).toMatchObject([
      { username: "alice-sub", roles: [] },
      { username: "alice-sub", roles: [] },
    ]);
  });
});
