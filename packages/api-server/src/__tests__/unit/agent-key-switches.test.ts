// TEST_OVERVIEW: the switches an owner grants an Agent's own platform key (#7425, ADR-143): the switches stay inside the `agent` and `parentAgent` roles and cover every change those roles allow; the grant stores one list of switch ids and a new grant gets them all; the key holds every read of its roles and the permissions of the granted switches, nothing else; the access decision refuses what a switch not granted would allow; a refusal for a switch not granted names that switch, on the side the call acted on; and the migrations together give every key and grant that existed before switches every switch there is now.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  accountOfUser,
  ALL_KEY_SWITCH_IDS,
  ALL_PERMISSIONS,
  authorize,
  denialError,
  DEFAULT_KEY_SWITCH_IDS,
  grants,
  grantScopeSchema,
  grantsEverySwitch,
  KEY_SWITCHES,
  keySwitchesOn,
  keySwitchPermissions,
  PLATFORM_AGENT_KEY_SCOPES,
  platformKeyScopes,
  platformOwnScope,
  refuseAgentKeyScopes,
  refuseKeySwitches,
  ROLES,
  type AccountResource,
  type AgentKeyScopes,
  type AgentResource,
  type Authenticated,
} from "api-server-api";
import { describe, expect, it } from "vitest";

import type { ApiKeyRow } from "../../modules/api-keys/domain/types.js";
import { agentKeyScopesOf } from "../../modules/api-keys/services/api-key-validator.js";

const ROLE_OF = { itself: ROLES.agent, subAgents: ROLES.parentAgent } as const;
const SIDES = ["itself", "subAgents"] as const;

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
  restricted: false,
  actsAsOwner: false,
});
const builder = agent("builder", null);
const tester = agent("tester", "builder");
const keyOf = (scopes: AgentKeyScopes): Authenticated => ({
  principal: { kind: "agent", id: "builder", account: ada },
  credential: { kind: "agentKey", id: "builder-key", scopes },
});
const heldWith = (...granted: string[]) =>
  platformKeyScopes(keySwitchPermissions(granted));
const allBut = (...ids: string[]) =>
  ALL_KEY_SWITCH_IDS.filter((id) => !ids.includes(id));

describe("the switches on an agent's key", () => {
  // TEST_SCENARIO: the grant offers fifteen switches, seven on the Agent itself and eight on its sub-agents, each with its own id and plain words; no switch names a permission its role there does not include, so none can give the key more than the two roles.
  it("stay inside the roles", () => {
    expect(keySwitchesOn("itself")).toHaveLength(7);
    expect(keySwitchesOn("subAgents")).toHaveLength(8);
    expect(new Set(ALL_KEY_SWITCH_IDS).size).toBe(KEY_SWITCHES.length);
    for (const s of KEY_SWITCHES) {
      expect(s.label).not.toMatch(/:/);
      for (const p of s.permissions) expect(ROLE_OF[s.side]).toContain(p);
    }
  });

  // TEST_SCENARIO: every permission of the two roles that changes something has a switch, so a change a role gains is held by no key until a person adds its switch and an owner grants it; what has no switch is a read, always held.
  it("cover every change the roles allow, and leave only reading switchless", () => {
    for (const side of SIDES) {
      const switched = new Set(
        keySwitchesOn(side).flatMap((s) => s.permissions),
      );
      for (const p of ROLE_OF[side])
        if (switched.has(p)) expect(p).toMatch(/:manage$/);
        else expect(p).toMatch(/:read$/);
    }
  });

  // TEST_SCENARIO: a new grant of the platform Connection, and a grant written with no list, as an older CLI sends, gets the default switches: every one but making sub-agents and making Apps, each of which starts a machine. The sub-agent switches are among them, so turning sub-agents on later gives the usual set at once. Only switch ids, each once, may be granted.
  it("give a new grant every switch but sub-agents and Apps, and only by id", () => {
    expect(DEFAULT_KEY_SWITCH_IDS).toEqual([
      "schedules",
      "skills",
      "artifacts",
      "session-messages",
      "owner-requests",
      "sub-agent-sessions",
      "sub-agent-files",
      "sub-agent-terminal",
      "sub-agent-lifecycle",
      "sub-agent-schedules",
      "sub-agent-connections",
      "sub-agent-network-rules",
      "sub-agent-spend-limits",
    ]);
    expect(platformOwnScope().switches).toEqual([...DEFAULT_KEY_SWITCH_IDS]);
    expect(grantScopeSchema.parse({ kind: "platform", reach: "own" })).toEqual(
      platformOwnScope(),
    );
    expect(refuseKeySwitches(ALL_KEY_SWITCH_IDS)).toBeNull();
    expect(refuseKeySwitches([])).toBeNull();
    expect(refuseKeySwitches(["schedules:manage"])).toMatch(/schedules:manage/);
    expect(refuseKeySwitches(["apps", "apps"])).toMatch(/twice/);
  });
});

describe("an agent's key", () => {
  // TEST_SCENARIO: with every switch granted, the key is allowed exactly what its roles give, permission by permission.
  it("holds its roles with every switch granted", () => {
    const held = heldWith(...ALL_KEY_SWITCH_IDS);
    for (const side of SIDES)
      for (const p of ALL_PERMISSIONS)
        expect(grants(held[side], p), `${side} ${p}`).toBe(
          grants(ROLE_OF[side], p),
        );
    expect(grantsEverySwitch(keySwitchPermissions(ALL_KEY_SWITCH_IDS))).toBe(
      true,
    );
  });

  // TEST_SCENARIO: with no switch granted, the key changes nothing anywhere, and still reads the Agent, its sub-agents and what each switch would manage where the table has a read of it.
  it("keeps every read with no switch granted", () => {
    const held = heldWith();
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

  // TEST_SCENARIO: the issue's acceptance: Ada takes "Manage their schedules" from builder's sub-agents. builder's key is refused a schedule on tester, for its scopes, still reads tester's schedules, and still makes a schedule on itself.
  it("is refused what its owner did not grant, and allowed the same on the other side", () => {
    const scopes = heldWith(...allBut("sub-agent-schedules"));
    expect(authorize(keyOf(scopes), "schedules:manage", tester)).toMatchObject({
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

  // TEST_SCENARIO: a new agent's key, with the default switches, is refused making a sub-agent or an App, and still manages its own schedules and its sub-agents' work.
  it("makes no sub-agent and no App with the default switches", () => {
    const scopes = heldWith(...DEFAULT_KEY_SWITCH_IDS);
    for (const permission of ["agents:manage", "apps:manage"] as const)
      expect(authorize(keyOf(scopes), permission, builder)).toMatchObject({
        allowed: false,
        denial: { reason: "scopeLacks" },
      });
    expect(authorize(keyOf(scopes), "schedules:manage", builder).allowed).toBe(
      true,
    );
    expect(authorize(keyOf(scopes), "sessions:manage", tester).allowed).toBe(
      true,
    );
  });

  // TEST_SCENARIO: the refusal an agent reads names the switch its owner turns on, and says only the owner does: making a sub-agent names "Create and delete sub-agents", making an App "Manage its Apps", and a schedule on a sub-agent the switch on its sub-agents, not the one on itself. A user's key is told only the permission it lacks.
  it("is told which switch its owner turns on", () => {
    const scopes = heldWith(...DEFAULT_KEY_SWITCH_IDS);
    const refusal = (decision: ReturnType<typeof authorize>): string => {
      if (decision.allowed) throw new Error("expected a refusal");
      return denialError(decision.denial).message;
    };
    const subAgent = refusal(
      authorize(keyOf(scopes), "agents:manage", builder),
    );
    expect(subAgent).toContain(
      '"Create and delete sub-agents" (create-sub-agents)',
    );
    expect(subAgent).toContain("--switch-on create-sub-agents");
    expect(subAgent).toContain("only the owner, signed in, turns it on");
    expect(refusal(authorize(keyOf(scopes), "apps:manage", builder))).toContain(
      '"Manage its Apps" (apps)',
    );
    const onTester = refusal(
      authorize(
        keyOf(heldWith(...allBut("sub-agent-schedules"))),
        "schedules:manage",
        tester,
      ),
    );
    expect(onTester).toContain("(sub-agent-schedules)");
    expect(
      denialError({
        principal: {
          kind: "user",
          id: "ada",
          verifiedEmail: null,
          operator: false,
        },
        permission: "agents:manage",
        resource: { kind: "agent", id: "builder" },
        reason: "scopeLacks",
      }).message,
    ).toBe('This key does not hold "agents:manage".');
  });

  // TEST_SCENARIO: a switch id the table no longer has, or a stored permission no switch of its side turns on, gives the key nothing.
  it("holds nothing a switch of its side does not turn on", () => {
    expect(keySwitchPermissions(["gone"])).toEqual({
      itself: [],
      subAgents: [],
    });
    const held = platformKeyScopes({
      itself: ["connections:manage", "spendLimits:manage"],
      subAgents: ["agents:manage", "skills:manage"],
    });
    expect(held.itself).not.toContain("connections:manage");
    expect(held.subAgents).not.toContain("agents:manage");
    expect(held.subAgents).not.toContain("skills:manage");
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
    ...over,
  });

  // TEST_SCENARIO: the key holds the permissions of the switches it stores and every read of its roles; a stored name the table does not have allows nothing.
  it("holds what its stored switches give, with every read", () => {
    const granted = keySwitchPermissions(
      allBut("schedules", "sub-agent-terminal"),
    );
    const held = agentKeyScopesOf(
      row({
        scopes: [...granted.itself, "gone:manage"],
        subAgentScopes: granted.subAgents,
      }),
    );
    expect(held).toEqual(platformKeyScopes(granted));
    expect(held.itself).not.toContain("schedules:manage");
    expect(held.itself).toContain("schedules:read");
    expect(held.subAgents).not.toContain("terminal:manage");
    expect(held.subAgents).toContain("sessions:manage");
  });
});

describe("the migrations that give keys and grants their switches", () => {
  const sqlOf = (file: string) =>
    readFileSync(
      fileURLToPath(new URL(`../../../../db/drizzle/${file}`, import.meta.url)),
      "utf8",
    );
  const switches = sqlOf("0021_agent_key_switches.sql");
  const added = sqlOf(
    "0023_key_switches_for_session_messages_and_owner_requests.sql",
  );
  const quoted = (fragment: string) =>
    [...fragment.matchAll(/'([^']+)'|"([^"]+)"/g)].map((m) => m[1] ?? m[2]);
  const between = (text: string, from: string, to: string) => {
    const start = text.indexOf(from);
    return text.slice(start, text.indexOf(to, start));
  };

  // TEST_SCENARIO: every key the platform issued and every platform grant existing before switches gets every switch of the table from the two migrations together: the first wrote the switches of its release, the second adds the two new switches to every grant and their permissions to every key, so nothing any Agent may do changes on either update.
  it("grant every switch there is to what existed before switches", () => {
    const every = keySwitchPermissions(ALL_KEY_SWITCH_IDS);
    const keys = switches.slice(switches.indexOf("UPDATE api_keys"));
    const newPermissions = quoted(between(added, "unnest(ARRAY[", "]::text[]"));
    expect(
      new Set([
        ...quoted(between(keys, "SET scopes", "sub_agent_scopes")),
        ...newPermissions,
      ]),
    ).toEqual(new Set(every.itself));
    expect(
      new Set([
        ...quoted(between(keys, "sub_agent_scopes =", "WHERE")),
        ...newPermissions,
      ]),
    ).toEqual(new Set(every.subAgents));
    const grants = switches.slice(switches.indexOf("UPDATE connection_grants"));
    const first = JSON.parse(
      quoted(grants.slice(grants.indexOf("'["), grants.indexOf("]'") + 2))[0]!,
    ) as string[];
    const second = JSON.parse(
      quoted(between(added, "jsonb_array_elements_text(", "::jsonb"))[0]!,
    ) as string[];
    expect([...first, ...second].sort()).toEqual(
      [...ALL_KEY_SWITCH_IDS].sort(),
    );
    expect(PLATFORM_AGENT_KEY_SCOPES.itself).toBe(ROLES.agent);
  });
});
