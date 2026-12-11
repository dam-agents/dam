// TEST_OVERVIEW: an owner's narrowing of an Agent's own platform key (#7425, ADR-143): the switches it is made of stay inside the `agent` and `parentAgent` roles and cover every change those roles allow, a narrowed key holds only the switches turned on with reading always on, an un-narrowed key grows with its roles, and the access decision refuses what a switch turned off.
import {
  accountOfUser,
  authorize,
  grants,
  KEY_SWITCHES,
  keyNarrowingOf,
  keyNarrowingOn,
  keySwitchesOn,
  keySwitchIsNew,
  keySwitchIsOn,
  narrowedKeyScopes,
  PLATFORM_AGENT_KEY_SCOPES,
  refuseAgentKeyScopes,
  refuseKeyNarrowing,
  ROLES,
  type AccountResource,
  type AgentKeyScopes,
  type AgentResource,
  type Authenticated,
  type KeyNarrowing,
} from "api-server-api";
import { describe, expect, it } from "vitest";

import type { ApiKeyRow } from "../../modules/api-keys/domain/types.js";
import { agentKeyScopesOf } from "../../modules/api-keys/services/api-key-validator.js";

const ROLE_OF = { itself: ROLES.agent, subAgents: ROLES.parentAgent } as const;
const SIDES = ["itself", "subAgents"] as const;
const ALL_ON = new Set(KEY_SWITCHES.map((s) => s.id));

const ada: AccountResource = {
  kind: "account",
  id: accountOfUser("ada"),
  owner: "ada",
};
const agent = (id: string, parent: string | null): AgentResource => ({
  kind: "agent",
  id,
  account: ada,
  parent,
  editors: [],
  actsAsOwner: false,
});
const builder = agent("builder", null);
const tester = agent("tester", "builder");
const keyOf = (scopes: AgentKeyScopes): Authenticated => ({
  principal: { kind: "agent", id: "builder", account: ada },
  credential: { kind: "agentKey", id: "builder-key", scopes },
});
const without = (...ids: string[]): KeyNarrowing =>
  keyNarrowingOf(new Set([...ALL_ON].filter((id) => !ids.includes(id))));

describe("the switches on an agent's key", () => {
  // TEST_SCENARIO: the grant offers about a dozen switches, five on the Agent itself and eight on its sub-agents, each with its own id and plain words; no switch names a permission its role there does not include, so none can give the key more than the two roles.
  it("stay inside the roles", () => {
    expect(keySwitchesOn("itself")).toHaveLength(5);
    expect(keySwitchesOn("subAgents")).toHaveLength(8);
    expect(new Set(KEY_SWITCHES.map((s) => s.id)).size).toBe(
      KEY_SWITCHES.length,
    );
    for (const s of KEY_SWITCHES) {
      expect(s.label).not.toMatch(/:/);
      for (const p of s.permissions) expect(ROLE_OF[s.side]).toContain(p);
    }
  });

  // TEST_SCENARIO: every permission of the two roles that changes something has a switch, so what a role gains that changes something stays off on a narrowed key until a person adds its switch; what has none is a read, always on.
  it("cover every change the roles allow, and leave only reading switchless", () => {
    for (const side of SIDES) {
      const switched = new Set(
        keySwitchesOn(side).flatMap((s) => s.permissions),
      );
      for (const p of ROLE_OF[side])
        if (!switched.has(p)) expect(p).toMatch(/:read$/);
      for (const p of ROLE_OF[side])
        if (p.endsWith(":manage")) expect(switched).toContain(p);
    }
  });
});

describe("a narrowed key", () => {
  // TEST_SCENARIO: with every switch on, a narrowed key holds exactly what its roles give.
  it("holds its roles with every switch on", () => {
    const held = narrowedKeyScopes(keyNarrowingOn(keyNarrowingOf(ALL_ON)));
    for (const side of SIDES)
      expect(new Set(held[side])).toEqual(new Set(ROLE_OF[side]));
  });

  // TEST_SCENARIO: with every switch off, the key changes nothing anywhere, and still reads the Agent, its sub-agents and what each switch would manage where the table has a read of it.
  it("keeps reading with every switch off", () => {
    const held = narrowedKeyScopes(keyNarrowingOn(keyNarrowingOf(new Set())));
    for (const side of SIDES)
      expect(held[side].filter((p) => p.endsWith(":manage"))).toEqual([]);
    expect(held.itself).toEqual(
      expect.arrayContaining([
        "agents:read",
        "schedules:read",
        "skills:read",
        "artifacts:read",
        "apps:read",
        "metrics:read",
        "spend:read",
      ]),
    );
    expect(held.subAgents).toEqual(
      expect.arrayContaining([
        "agents:read",
        "sessions:read",
        "schedules:read",
        "connections:read",
        "egressRules:read",
      ]),
    );
    expect(refuseAgentKeyScopes(held)).toBeNull();
  });

  // TEST_SCENARIO: the issue's acceptance: Ada switches off managing schedules on builder's sub-agents. builder's key is refused a schedule on tester, for its scopes, and still makes one on itself.
  it("is refused what its owner switched off, and allowed the same on the other side", () => {
    const scopes = narrowedKeyScopes(
      keyNarrowingOn(without("sub-agent-schedules")),
    );
    const onTester = authorize(keyOf(scopes), "schedules:manage", tester);
    expect(onTester).toMatchObject({
      allowed: false,
      denial: { reason: "scopeLacks" },
    });
    expect(authorize(keyOf(scopes), "schedules:read", tester).allowed).toBe(
      true,
    );
    expect(authorize(keyOf(scopes), "schedules:manage", builder)).toEqual({
      allowed: true,
      role: "agent",
    });
  });

  // TEST_SCENARIO: a switch the owner has not seen, as one a role gains after she chose, reads as new and off, so she sees it and may turn it on; a switch she chose reads as what she chose, and nothing is new where nothing is narrowed.
  it("shows a switch its owner has not seen as new and off", () => {
    const chosen = without("skills");
    const seen: KeyNarrowing = {
      ...chosen,
      itself: {
        on: chosen.itself.on.filter((p) => p !== "apps:manage"),
        off: chosen.itself.off,
      },
    };
    const apps = KEY_SWITCHES.find((s) => s.id === "apps")!;
    const skills = KEY_SWITCHES.find((s) => s.id === "skills")!;
    expect(keySwitchIsNew(seen, apps)).toBe(true);
    expect(keySwitchIsOn(seen, apps)).toBe(false);
    expect(keySwitchIsNew(seen, skills)).toBe(false);
    expect(keySwitchIsOn(seen, skills)).toBe(false);
    expect(keySwitchIsNew(undefined, apps)).toBe(false);
    expect(keySwitchIsOn(undefined, apps)).toBe(true);
    expect(
      grants(narrowedKeyScopes(keyNarrowingOn(seen)).itself, "apps:manage"),
    ).toBe(false);
  });

  // TEST_SCENARIO: only a switch's own permissions may be turned on or off, on its own side, and never both at once.
  it("is refused a name outside its side's switches", () => {
    const side = (on: string[], off: string[] = []) => ({ on, off });
    expect(refuseKeyNarrowing(without())).toBeNull();
    expect(
      refuseKeyNarrowing({
        itself: side(["install:manage"]),
        subAgents: side([]),
      }),
    ).toMatch(/install:manage/);
    expect(
      refuseKeyNarrowing({
        itself: side([]),
        subAgents: side([], ["skills:manage"]),
      }),
    ).toMatch(/sub-agents/);
    expect(
      refuseKeyNarrowing({
        itself: side(["apps:manage"], ["apps:manage"]),
        subAgents: side([]),
      }),
    ).toMatch(/both/);
  });
});

describe("the key the platform issues, as authentication reads it", () => {
  const row = (over: Partial<ApiKeyRow> = {}): ApiKeyRow => ({
    id: "key-1",
    ownerSub: "ada",
    name: "platform · builder",
    hash: "hash",
    scopes: [],
    agentId: "builder",
    subAgentScopes: [],
    expiresAt: null,
    createdAt: new Date(0),
    lastUsedAt: null,
    revokedAt: null,
    revokedReason: null,
    holdsRoles: true,
    narrowed: false,
    ...over,
  });

  // TEST_SCENARIO: an un-narrowed key holds its roles' own lists, not a copy, so a permission added to a role reaches it with no change to the key.
  it("holds its roles' own lists until its owner narrows it", () => {
    const held = agentKeyScopesOf(row());
    expect(held).toBe(PLATFORM_AGENT_KEY_SCOPES);
    expect(held.itself).toBe(ROLES.agent);
    expect(held.subAgents).toBe(ROLES.parentAgent);
  });

  // TEST_SCENARIO: a narrowed key holds the switches its lists name, with everything no switch covers; a stored name the table does not have allows nothing.
  it("holds what its narrowing turns on once narrowed", () => {
    const on = keyNarrowingOn(without("schedules", "sub-agent-terminal"));
    const held = agentKeyScopesOf(
      row({
        narrowed: true,
        scopes: [...on.itself, "gone:manage"],
        subAgentScopes: on.subAgents,
      }),
    );
    expect(held).toEqual(narrowedKeyScopes(on));
    expect(held.itself).not.toContain("schedules:manage");
    expect(held.itself).toContain("schedules:read");
    expect(held.subAgents).not.toContain("terminal:manage");
    expect(held.subAgents).toContain("sessions:manage");
  });
});
