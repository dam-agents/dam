// TEST_OVERVIEW: authentication's one answer, the caller (ADR-141, ADR-143): a sign-in proves a user with a verified email only, an Agent's own key and a key made for one Agent prove that Agent, any other key its person; and the bridge from the scopes keys are stored with today to permission names never gives a key a person-only permission, a change through a read scope, or more on an Agent than an Agent may ever hold.
import {
  grants,
  KEY_PERMISSIONS,
  PERMISSIONS,
  PLATFORM_AGENT_KEY_SCOPES,
  ROLES,
  type Scope,
} from "api-server-api";
import { describe, expect, it } from "vitest";

import {
  callerOfKey,
  callerOfSignIn,
} from "../../apps/api-server/access/authenticated.js";
import {
  agentKeyScopesOfStoredScopes,
  permissionsOfStoredScopes,
} from "../../apps/api-server/access/stored-scopes.js";

const STORED: readonly Scope[] = [
  "agents:read",
  "agents:operate",
  "agents:manage",
  "credentials:read",
  "credentials:manage",
  "satellites:serve",
];

const key = (overrides: {
  scopes?: Scope[];
  agentIds?: string[] | "*";
  agentId?: string;
}) => ({
  id: "k1",
  ownerSub: "ada",
  scopes: overrides.scopes ?? ["agents:read"],
  agentIds: overrides.agentIds ?? "*",
  ...(overrides.agentId === undefined ? {} : { agentId: overrides.agentId }),
});

describe("the caller a sign-in proves", () => {
  // TEST_SCENARIO: a verified email is kept, trimmed and in lower case; an unverified one, or none, leaves the user without an email, so they match no Editor List.
  it("keeps a verified email only", () => {
    expect(
      callerOfSignIn({
        sub: "ben",
        email: " Ben@Example.TEST ",
        emailVerified: true,
        operator: false,
      }).principal,
    ).toMatchObject({
      kind: "user",
      id: "ben",
      verifiedEmail: "ben@example.test",
    });
    for (const emailVerified of [false, undefined, "true"])
      expect(
        callerOfSignIn({
          sub: "ben",
          email: "ben@example.test",
          emailVerified,
          operator: false,
        }).principal,
      ).toMatchObject({ verifiedEmail: null });
  });
});

describe("the caller a key proves", () => {
  // TEST_SCENARIO: the key the platform issues to an Agent proves that Agent, in its owner's account, holding what the platform-issued key holds, whatever scopes it was stored with.
  it("proves an Agent with the platform-issued key's lists", () => {
    const caller = callerOfKey(
      key({ scopes: ["agents:manage"], agentId: "triage" }),
    );
    expect(caller).toEqual({
      ok: true,
      value: {
        principal: {
          kind: "agent",
          id: "triage",
          account: { kind: "account", id: "ada", owner: "ada" },
        },
        credential: {
          kind: "agentKey",
          id: "k1",
          scopes: PLATFORM_AGENT_KEY_SCOPES,
        },
      },
    });
  });

  // TEST_SCENARIO: a key a person made for one Agent proves that Agent, holding only what an Agent may ever hold on itself and nothing on sub-agents.
  it("proves the one Agent a key was made for, within the Agent's ceiling", () => {
    const caller = callerOfKey(
      key({ scopes: [...STORED], agentIds: ["triage"] }),
    );
    if (!caller.ok || caller.value.credential.kind !== "agentKey")
      throw new Error("expected an Agent's key");
    expect(caller.value.principal).toMatchObject({
      kind: "agent",
      id: "triage",
    });
    const { itself, subAgents } = caller.value.credential.scopes;
    expect(itself.length).toBeGreaterThan(0);
    expect(itself.filter((p) => !grants(ROLES.agent, p))).toEqual([]);
    expect(subAgents).toEqual([]);
  });

  // TEST_SCENARIO: a key that names several Agents, or a list with no Agent, proves no principal and is refused.
  it("refuses a key bound to several Agents", () => {
    expect(callerOfKey(key({ agentIds: ["triage", "scratch"] }))).toEqual({
      ok: false,
      error: "boundToSeveralAgents",
    });
    expect(callerOfKey(key({ agentIds: [] }))).toEqual({
      ok: false,
      error: "boundToSeveralAgents",
    });
  });

  // TEST_SCENARIO: any other key proves its person with no email, so it is never an editor, and with the permissions its stored scopes translate to.
  it("proves the person who made any other key", () => {
    expect(callerOfKey(key({ scopes: ["credentials:read"] }))).toEqual({
      ok: true,
      value: {
        principal: {
          kind: "user",
          id: "ada",
          verifiedEmail: null,
          operator: false,
        },
        credential: { kind: "userKey", id: "k1", scopes: ["credentials:read"] },
      },
    });
  });
});

describe("the bridge from stored scopes", () => {
  // TEST_SCENARIO: no stored scope translates to a permission only a person signed in may use, or to one outside what a key may hold.
  it("never gives a key a person-only permission", () => {
    const all = permissionsOfStoredScopes(STORED);
    expect(all.filter((p) => PERMISSIONS[p].signedInOnly === true)).toEqual([]);
    expect(all.filter((p) => !KEY_PERMISSIONS.includes(p))).toEqual([]);
  });

  // TEST_SCENARIO: the two read scopes translate to read permissions only, so a key stored to read can change nothing.
  it("translates a read scope to reads only", () => {
    for (const scope of ["agents:read", "credentials:read"] as const)
      expect(
        permissionsOfStoredScopes([scope]).filter((p) => !p.endsWith(":read")),
      ).toEqual([]);
  });

  // TEST_SCENARIO: serving as a satellite translates to taking satellite jobs alone.
  it("translates serving as a satellite to the satellite jobs alone", () => {
    expect(permissionsOfStoredScopes(["satellites:serve"])).toEqual([
      "satelliteJobs:manage",
    ]);
  });

  // TEST_SCENARIO: a key made for one Agent holds on it nothing an Agent's role does not include, even one stored with every scope.
  it("holds an Agent's key within the Agent's role", () => {
    const { itself } = agentKeyScopesOfStoredScopes(STORED);
    expect(itself.filter((p) => !grants(ROLES.agent, p))).toEqual([]);
  });
});
