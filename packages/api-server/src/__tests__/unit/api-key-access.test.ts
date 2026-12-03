// TEST_OVERVIEW: what a principal may do is a list of entries, each an area of the API, an action in it and the Agents it reaches. The entries add up, reading comes with operating or managing, and each action keeps its own reach. A key made of scopes and one agent binding holds one entry for each scope, and the live sockets of an Agent open for the keys that operate that Agent.
import type { IncomingMessage } from "node:http";

import {
  accessEntrySchema,
  accessOf,
  allows,
  allowsOnAgent,
  narrowestReach,
  reachOf,
  type AccessEntry,
  type UserIdentity,
} from "api-server-api";
import { describe, expect, it } from "vitest";

import {
  operatesAgent,
  operatesAgents,
} from "../../apps/api-server/admission/auth.js";
import { createRelayAdmission } from "../../apps/api-server/agent-proxies/upgrade.js";

const READ = { area: "agents", action: "read" } as const;
const OPERATE = { area: "agents", action: "operate" } as const;
const MANAGE = { area: "agents", action: "manage" } as const;

const key = (
  scopes: UserIdentity["scopes"],
  agentIds: UserIdentity["agentIds"],
): UserIdentity => ({
  sub: "alice",
  preferredUsername: "alice",
  scopes,
  agentIds,
  keyId: "key-1",
});

describe("the entries a principal holds", () => {
  // TEST_SCENARIO: a key made of scopes and one agent binding. It holds one entry for each scope, and the binding is the reach of every one of them; a key bound to every agent reaches all.
  it("are one for each scope of a key, with the key's binding as reach", () => {
    expect(
      accessOf(key(["agents:read", "credentials:manage"], ["bot"])),
    ).toEqual([
      { area: "agents", action: "read", reach: ["bot"] },
      { area: "credentials", action: "manage", reach: ["bot"] },
    ]);
    expect(accessOf(key(["satellites:serve"], "*"))).toEqual([
      { area: "satellites", action: "serve", reach: "all" },
    ]);
  });

  // TEST_SCENARIO: one entry reads every agent and another operates one of them. The key reads all of them and operates only the one, so a wider reach of one action never widens another.
  it("keep a reach of their own for each action", () => {
    const access: AccessEntry[] = [
      { area: "agents", action: "read", reach: "all" },
      { area: "agents", action: "operate", reach: ["bot"] },
    ];
    expect(allowsOnAgent(access, READ, "other")).toBe(true);
    expect(allowsOnAgent(access, OPERATE, "bot")).toBe(true);
    expect(allowsOnAgent(access, OPERATE, "other")).toBe(false);
    expect(allows(access, MANAGE)).toBe(false);
  });

  // TEST_SCENARIO: two entries for the same action name different agents. The key reaches both.
  it("add up", () => {
    const access: AccessEntry[] = [
      { area: "agents", action: "operate", reach: ["bot"] },
      { area: "agents", action: "operate", reach: ["other"] },
    ];
    expect(allowsOnAgent(access, OPERATE, "bot")).toBe(true);
    expect(allowsOnAgent(access, OPERATE, "other")).toBe(true);
    expect(allowsOnAgent(access, OPERATE, "third")).toBe(false);
  });

  // TEST_SCENARIO: reading an area comes with operating or managing it, on the agents that entry reaches. Operating and managing do not come with each other, an entry of another area gives nothing here, and serving satellites reads nothing.
  it("read what they operate or manage, and nothing else", () => {
    expect(
      allowsOnAgent(accessOf(key(["agents:operate"], ["bot"])), READ, "bot"),
    ).toBe(true);
    expect(
      allowsOnAgent(accessOf(key(["agents:operate"], ["bot"])), READ, "other"),
    ).toBe(false);
    expect(allows(accessOf(key(["agents:manage"], "*")), OPERATE)).toBe(false);
    expect(allows(accessOf(key(["agents:operate"], "*")), MANAGE)).toBe(false);
    expect(allows(accessOf(key(["credentials:manage"], "*")), READ)).toBe(
      false,
    );
    expect(
      allows(accessOf(key(["satellites:serve"], "*")), {
        area: "satellites",
        action: "read",
      }),
    ).toBe(false);
  });

  // TEST_SCENARIO: every agent a key was bound to is deleted, so its binding is an empty list. The key still holds its action and reaches no agent.
  it("stay when no agent is left in their reach", () => {
    const access = accessOf(key(["agents:read"], []));
    expect(allows(access, READ)).toBe(true);
    expect(allowsOnAgent(access, READ, "bot")).toBe(false);
  });
});

function admit(user: UserIdentity) {
  return createRelayAdmission({
    authenticate: async () =>
      ({ ok: true, principal: { user, azp: "", roles: [] } }) as never,
    standingOf: async () => ({ role: "owner" }),
    editorSockets: { track: () => {}, close: () => {} },
    isTermsAccepted: async () => true,
    surfaceAttribution: { uiClientId: "platform-ui", cliClientId: "cli" },
  })(
    { headers: {}, socket: {} } as IncomingMessage,
    new URL("http://x/api/agents/bot/acp?token=pk_x&passive=1"),
    "bot",
    { kind: "acp", permission: "sessions" },
  );
}

describe("an agent's live sockets", () => {
  // TEST_SCENARIO: the owner's keys open the chat of the agent "bot". A key that operates it is admitted; a key that only reads it, one that operates another agent, and one that manages every agent are refused.
  it("open for a key that operates that agent", async () => {
    expect(await admit(key(["agents:operate"], ["bot"]))).toMatchObject({
      ok: true,
    });
    expect(await admit(key(["agents:operate"], "*"))).toMatchObject({
      ok: true,
    });
    for (const refused of [
      key(["agents:read"], ["bot"]),
      key(["agents:operate"], ["other"]),
      key(["agents:manage", "agents:read"], "*"),
    ])
      expect(await admit(refused)).toEqual({
        ok: false,
        kind: "not-permitted",
      });
  });

  // TEST_SCENARIO: the file import and the runtime's tRPC relay answer a key in two steps: whether it operates agents at all, then whether it operates this one.
  it("tell a key that operates no agent from one that operates another", () => {
    expect(operatesAgents(key(["agents:read"], "*"))).toBe(false);
    expect(operatesAgents(key(["agents:operate"], ["other"]))).toBe(true);
    expect(operatesAgent(key(["agents:operate"], ["other"]), "bot")).toBe(
      false,
    );
    expect(operatesAgent(key(["agents:operate"], ["bot"]), "bot")).toBe(true);
  });
});

describe("an entry that names agent permissions", () => {
  const schedulesOnBot: AccessEntry = {
    area: "agents",
    action: "manage",
    reach: ["bot"],
    permissions: ["schedules"],
  };
  const readBot: AccessEntry = {
    area: "agents",
    action: "read",
    reach: ["bot"],
  };

  // TEST_SCENARIO: a key holds an entry that manages one agent for the schedules permission alone. An act on one agent that declares that permission is in its reach. One that declares another permission, or none, is not.
  it("gives its action only to an act that declares one of them", () => {
    const access = [schedulesOnBot];
    expect(reachOf(access, MANAGE, { permission: "schedules" })).toEqual([
      "bot",
    ]);
    expect(reachOf(access, MANAGE, { permission: "delete" })).toBeNull();
    expect(reachOf(access, MANAGE, { permission: null })).toBeNull();
  });

  // TEST_SCENARIO: the same entry is asked across agents, by a relay to one agent, and for the read that managing otherwise brings. It gives none of them: the key manages no agent as a whole, operates none and reads none by it.
  it("gives nothing across agents, to a relay, or as another action", () => {
    const access = [schedulesOnBot];
    expect(allows(access, MANAGE)).toBe(false);
    expect(allowsOnAgent(access, MANAGE, "bot")).toBe(false);
    expect(allowsOnAgent(access, OPERATE, "bot")).toBe(false);
    expect(reachOf(access, READ, { permission: "schedules" })).toBeNull();
    expect(reachOf(access, READ)).toBeNull();
  });

  // TEST_SCENARIO: the key also holds a plain entry that reads its agent. The read entry gives every read on that agent, and the entry with permissions still gives no more than its own. Beside an entry that reaches every agent, the narrowed entry keeps the key's narrowest reach at its one agent.
  it("adds to the plain entries beside it and widens none", () => {
    const access = [readBot, schedulesOnBot];
    expect(reachOf(access, READ, { permission: "view" })).toEqual(["bot"]);
    expect(reachOf(access, READ)).toEqual(["bot"]);
    expect(reachOf(access, MANAGE, { permission: "view" })).toBeNull();
    expect(
      narrowestReach([
        { area: "agents", action: "read", reach: "all" },
        schedulesOnBot,
      ]),
    ).toEqual(["bot"]);
  });

  // TEST_SCENARIO: an entry is read from what the platform stored. Permissions are accepted on the agents area only, must be known permissions, and an empty list is refused, so no stored entry means "no permission at all" by an empty list.
  it("is accepted only on agents, with known permissions", () => {
    expect(accessEntrySchema.safeParse(schedulesOnBot).success).toBe(true);
    expect(
      accessEntrySchema.safeParse({
        area: "credentials",
        action: "manage",
        reach: "all",
        permissions: ["schedules"],
      }).success,
    ).toBe(false);
    expect(
      accessEntrySchema.safeParse({ ...schedulesOnBot, permissions: [] })
        .success,
    ).toBe(false);
    expect(
      accessEntrySchema.safeParse({
        ...schedulesOnBot,
        permissions: ["everything"],
      }).success,
    ).toBe(false);
  });
});
