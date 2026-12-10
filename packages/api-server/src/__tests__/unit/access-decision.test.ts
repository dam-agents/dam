// TEST_OVERVIEW: the one decision access is answered by (ADR-141 to ADR-143), checked as a whole: for every permission, which principals holding which credentials it allows on an Agent, a sub-agent, an account and the install, printed to a file a reviewer reads line by line; and the rules that keep any Agent from gaining reach, each stated as its own test.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  accountOfUser,
  ALL_PERMISSIONS,
  authorize,
  grants,
  KEY_PERMISSIONS,
  keyScopeRefusalMessage,
  PERMISSIONS,
  PLATFORM_AGENT_KEY_SCOPES,
  refuseAgentKeyScopes,
  refuseUserKeyScopes,
  ROLES,
  rolesOn,
  type AccountResource,
  type AgentResource,
  type Authenticated,
  type Permission,
  type Resource,
} from "api-server-api";
import { describe, expect, it } from "vitest";

const ada: AccountResource = {
  kind: "account",
  id: accountOfUser("ada"),
  owner: "ada",
};
const agentIn = (
  id: string,
  parent: string | null,
  editors: string[] = [],
  actsAsOwner = false,
): AgentResource => ({
  kind: "agent",
  id,
  account: ada,
  parent,
  editors,
  actsAsOwner,
});
const builder = agentIn("builder", null, ["ben@example.test"]);
const actingBuilder = agentIn("builder", null, ["ben@example.test"], true);
const tester = agentIn("tester", "builder");
const scratch = agentIn("scratch", null);
const kimsAccount: AccountResource = {
  kind: "account",
  id: accountOfUser("kim"),
  owner: "kim",
};
const kimsBuilder: AgentResource = {
  ...agentIn("builder", "builder"),
  account: kimsAccount,
};
const install: Resource = { kind: "install" };

const user = (
  id: string,
  options: { email?: string; operator?: boolean } = {},
) => ({
  kind: "user" as const,
  id,
  verifiedEmail: options.email ?? null,
  operator: options.operator ?? false,
});
const signedIn = (principal: ReturnType<typeof user>): Authenticated => ({
  principal,
  credential: { kind: "session" },
});
const userKey = (
  principal: ReturnType<typeof user>,
  scopes: readonly Permission[],
): Authenticated => ({
  principal: { ...principal, verifiedEmail: null },
  credential: { kind: "userKey", id: "key", scopes },
});
const agentKey = (
  id: string,
  scopes: { itself: readonly Permission[]; subAgents: readonly Permission[] },
): Authenticated => ({
  principal: { kind: "agent", id, account: ada },
  credential: { kind: "agentKey", id: `${id}-key`, scopes },
});
const SITUATIONS: Record<string, [Authenticated, Resource]> = {
  "Ada, signed in, on her Agent": [signedIn(user("ada")), builder],
  "Ada's key with every scope a key may hold, on her Agent": [
    userKey(user("ada"), KEY_PERMISSIONS),
    builder,
  ],
  "Ben, signed in, an editor of the Agent": [
    signedIn(user("ben", { email: "ben@example.test" })),
    builder,
  ],
  "Ben, signed in, on the Editor List of an Agent that acts as its owner": [
    signedIn(user("ben", { email: "ben@example.test" })),
    actingBuilder,
  ],
  "Ada, signed in, on her Agent that acts as her": [
    signedIn(user("ada")),
    actingBuilder,
  ],
  "Ben's key, an editor of the Agent": [
    userKey(user("ben", { email: "ben@example.test" }), KEY_PERMISSIONS),
    builder,
  ],
  "the Agent's platform-issued key, on itself": [
    agentKey("builder", PLATFORM_AGENT_KEY_SCOPES),
    builder,
  ],
  "the Agent's platform-issued key, on its sub-agent": [
    agentKey("builder", PLATFORM_AGENT_KEY_SCOPES),
    tester,
  ],
  "a sub-agent's key with all its roles allow, on its parent": [
    agentKey("tester", PLATFORM_AGENT_KEY_SCOPES),
    builder,
  ],
  "the Agent's key with all its roles allow, on another Agent of the account": [
    agentKey("builder", PLATFORM_AGENT_KEY_SCOPES),
    scratch,
  ],
  "the Agent's key with all its roles allow, on an Agent of another account with the same id and itself as parent":
    [agentKey("builder", PLATFORM_AGENT_KEY_SCOPES), kimsBuilder],
  "Kim, signed in, with no relation to the Agent": [
    signedIn(user("kim")),
    builder,
  ],
  "Ada, signed in, on her account": [signedIn(user("ada")), ada],
  "Ada's key with every scope a key may hold, on her account": [
    userKey(user("ada"), KEY_PERMISSIONS),
    ada,
  ],
  "the Agent's key with all its roles allow, on its account": [
    agentKey("builder", PLATFORM_AGENT_KEY_SCOPES),
    ada,
  ],
  "Kim, signed in, a platform operator, on the install": [
    signedIn(user("kim", { operator: true })),
    install,
  ],
  "Ada, signed in, on the install": [signedIn(user("ada")), install],
};

const allowedIn = (situation: string): Permission[] => {
  const [caller, resource] = SITUATIONS[situation]!;
  return ALL_PERMISSIONS.filter((p) => authorize(caller, p, resource).allowed);
};

const RECORD = fileURLToPath(
  new URL("./access-decisions.json", import.meta.url),
);

describe("the access decision", () => {
  // TEST_SCENARIO: every permission is decided in every situation, and the situations each permission is allowed in are the ones the record lists for it; any change to who may do what is a changed line of that file.
  it("allows each permission in exactly the situations the record lists", () => {
    const found = Object.fromEntries(
      [...ALL_PERMISSIONS]
        .sort()
        .map((p) => [
          p,
          Object.keys(SITUATIONS).filter((s) => allowedIn(s).includes(p)),
        ]),
    );
    if (process.env.RECORD_ACCESS_DECISIONS === "1")
      writeFileSync(RECORD, `${JSON.stringify(found, null, 2)}\n`);
    expect(found).toEqual(JSON.parse(readFileSync(RECORD, "utf8")));
  });

  // TEST_SCENARIO: an Agent's key that names everything its roles allow is allowed nothing on its account, nothing on another Agent of the account, nothing on an Agent of another account even one whose record names it, and a sub-agent's key nothing on its parent.
  it("gives an Agent nothing beyond itself and its sub-agents", () => {
    expect(
      allowedIn("the Agent's key with all its roles allow, on its account"),
    ).toEqual([]);
    expect(
      allowedIn(
        "the Agent's key with all its roles allow, on another Agent of the account",
      ),
    ).toEqual([]);
    expect(
      allowedIn("a sub-agent's key with all its roles allow, on its parent"),
    ).toEqual([]);
    expect(
      allowedIn(
        "the Agent's key with all its roles allow, on an Agent of another account with the same id and itself as parent",
      ),
    ).toEqual([]);
  });

  // TEST_SCENARIO: builder acts as Ada on the platform, and its stored Editor List still names Ben, as a write the checks missed could leave it. Ben holds no role there, so he is allowed nothing and the denial reads as if the Agent did not exist; Ada, its owner, is allowed everything she is on any Agent of hers.
  it("makes nobody an editor of an Agent that acts as its owner", () => {
    const [ben, resource] =
      SITUATIONS[
        "Ben, signed in, on the Editor List of an Agent that acts as its owner"
      ]!;
    expect(rolesOn(ben.principal, resource)).toEqual([]);
    expect(
      allowedIn(
        "Ben, signed in, on the Editor List of an Agent that acts as its owner",
      ),
    ).toEqual([]);
    expect(authorize(ben, "agents:read", resource)).toMatchObject({
      allowed: false,
      denial: { reason: "noRole" },
    });
    expect(allowedIn("Ada, signed in, on her Agent that acts as her")).toEqual(
      allowedIn("Ada, signed in, on her Agent"),
    );
  });

  // TEST_SCENARIO: a person whose email is on an Editor List is an editor only signed in; their key, which carries no email, finds nothing on the Agent, and the denial says so as a missing role.
  it("makes an editor only of a person signed in", () => {
    expect(allowedIn("Ben's key, an editor of the Agent")).toEqual([]);
    const [caller, resource] = SITUATIONS["Ben's key, an editor of the Agent"]!;
    expect(authorize(caller, "agents:read", resource)).toMatchObject({
      allowed: false,
      denial: { reason: "noRole" },
    });
  });

  // TEST_SCENARIO: a key, of a user or of an Agent, is never allowed a permission only a person signed in uses, even one that names it.
  it("allows no key a permission only a person signed in uses", () => {
    const signedInOnly = ALL_PERMISSIONS.filter(
      (p) => PERMISSIONS[p].signedInOnly === true,
    );
    expect(signedInOnly.length).toBeGreaterThan(0);
    const key = userKey(user("ada"), ALL_PERMISSIONS);
    for (const p of signedInOnly) {
      expect(authorize(key, p, builder)).toMatchObject({
        allowed: false,
        denial: { reason: "signedInOnly" },
      });
      expect(authorize(key, p, ada).allowed).toBe(false);
    }
  });

  // TEST_SCENARIO: a user's key that names one permission is allowed it exactly where its user, signed in, is allowed it, and is allowed nothing else; scopes only ever narrow.
  it("lets a user's key only narrow what its user may do", () => {
    for (const p of KEY_PERMISSIONS)
      for (const resource of [builder, tester, ada, install]) {
        const key = userKey(user("ada"), [p]);
        for (const asked of ALL_PERMISSIONS) {
          const byKey = authorize(key, asked, resource).allowed;
          const signedInToo = authorize(
            signedIn(user("ada")),
            asked,
            resource,
          ).allowed;
          expect(byKey).toBe(signedInToo && grants([p], asked));
        }
      }
  });

  // TEST_SCENARIO: each refusal names why: a role that lacks the permission, and a key whose scopes do not name what its role includes.
  it("names the reason of each denial", () => {
    expect(
      authorize(
        signedIn(user("ben", { email: "ben@example.test" })),
        "terminal:manage",
        builder,
      ),
    ).toEqual({
      allowed: false,
      denial: {
        principal: user("ben", { email: "ben@example.test" }),
        permission: "terminal:manage",
        resource: { kind: "agent", id: "builder" },
        reason: "roleLacks",
      },
    });
    expect(
      authorize(
        agentKey("builder", { itself: ["agents:read"], subAgents: [] }),
        "artifacts:manage",
        builder,
      ),
    ).toMatchObject({ allowed: false, denial: { reason: "scopeLacks" } });
  });
});

describe("the roles", () => {
  // TEST_SCENARIO: the owner includes everything an editor does, and an editor everything an Agent may ever do on itself; the key the platform issues to an Agent holds exactly its two roles, the same lists, so a role that grows grows the key.
  it("hold the ladder owner, editor, Agent, platform-issued Agent key", () => {
    for (const p of ROLES.editor) expect(grants(ROLES.owner, p), p).toBe(true);
    for (const p of ROLES.agent) expect(grants(ROLES.editor, p), p).toBe(true);
    expect(PLATFORM_AGENT_KEY_SCOPES.itself).toBe(ROLES.agent);
    expect(PLATFORM_AGENT_KEY_SCOPES.subAgents).toBe(ROLES.parentAgent);
  });

  // TEST_SCENARIO: the changes an editor may make are exactly working with the Agent: talking to it, its files, starting and stopping it, disabling and enabling it, making, renaming and deleting its sub-agents, answering and stopping them, its work, and leaving it. Everything that changes what the Agent holds or who reaches it is the owner's: a new one fails here until a person has decided it is not.
  it("let an editor change only the closed list of working with the Agent", () => {
    expect(ROLES.editor.filter((p) => p.endsWith(":manage"))).toEqual([
      "agents:manage",
      "artifacts:manage",
      "availability:manage",
      "chatForms:manage",
      "editorship:manage",
      "environments:manage",
      "files:manage",
      "lifecycle:manage",
      "schedules:manage",
      "sessions:manage",
      "skills:manage",
    ]);
    for (const p of [
      "approvals:manage",
      "channels:manage",
      "connections:manage",
      "credentialInjection:manage",
      "editors:manage",
      "egressRules:manage",
      "environmentMembers:manage",
      "envVars:manage",
      "grantScopes:manage",
      "harnessConfig:manage",
      "skillPublish:manage",
      "spendLimits:manage",
      "terminal:manage",
    ] as const)
      expect(grants(ROLES.editor, p), p).toBe(false);
  });

  // TEST_SCENARIO: the changes an Agent's key could ever be allowed to make are exactly the Agent's own work: its sub-agents, which it makes, renames and deletes, its artifacts, Environments, schedules and skills; and on its sub-agents, driving their work: their sessions, files, machine, starting and stopping them, and their schedules. On its sub-agents it also grants and takes back Connections and network rules, and sets a daily spend limit, the three changes there that are not their work: the service that writes each holds every grant to what the granting principal itself holds, and refuses an Agent every other write under those permissions, so none of them grants reach by itself. A sub-agent's calls count against every limit of the parent that pays for them, whatever limit the sub-agent has, and only a person continues past a limit, which takes `approvals:manage`. On a sub-agent it manages no Agents, since sub-agents are one level deep, and no role of an Agent disables or enables one, which only a person does. A new one fails here until a person has read every procedure that asks for it, and what each sets off, and adds it.
  it("let an Agent's key change only the closed list of the Agent's own work", () => {
    const changes = (role: "agent" | "parentAgent") =>
      ROLES[role].filter((p) => p.endsWith(":manage"));
    expect(changes("agent")).toEqual([
      "agents:manage",
      "artifacts:manage",
      "environments:manage",
      "schedules:manage",
      "skills:manage",
    ]);
    expect(changes("parentAgent")).toEqual([
      "connections:manage",
      "egressRules:manage",
      "files:manage",
      "lifecycle:manage",
      "schedules:manage",
      "sessions:manage",
      "spendLimits:manage",
      "terminal:manage",
    ]);
    for (const role of ["agent", "parentAgent"] as const)
      for (const p of ["availability:manage", "approvals:manage"] as const)
        expect(grants(ROLES[role], p), `${role} ${p}`).toBe(false);
  });

  // TEST_SCENARIO: the roles of an Agent include no permission only a person signed in uses, so everything they include is something a key may hold.
  it("give an Agent nothing a key may not hold", () => {
    for (const role of ["agent", "parentAgent"] as const)
      for (const p of ROLES[role]) {
        expect(PERMISSIONS[p].signedInOnly, `${role} ${p}`).toBeUndefined();
        expect(KEY_PERMISSIONS).toContain(p);
      }
  });

  // TEST_SCENARIO: a role, other than the owner's which is every permission, lists no read of a thing it already manages, so each list says each right once; and every permission is in some role, so none is dead.
  it("list each right once, and leave no permission in no role", () => {
    const listed = Object.entries(ROLES).filter(([role]) => role !== "owner");
    for (const [role, held] of listed)
      for (const p of held)
        if (p.endsWith(":read"))
          expect(
            held.includes(p.replace(/:read$/, ":manage") as Permission),
            `${role} lists ${p} and manages it`,
          ).toBe(false);
    for (const p of ALL_PERMISSIONS)
      expect(
        Object.values(ROLES).some((held) => grants(held, p)),
        p,
      ).toBe(true);
  });
});

describe("the scopes a key is made with", () => {
  // TEST_SCENARIO: a user's key and an Agent's key are refused a scope only a person signed in uses, and an Agent's key a scope its role there never includes, each with the sentence a person reads; the platform-issued key, which names the whole ceiling, is accepted.
  it("are refused outside what the key's kind may hold", () => {
    expect(refuseUserKeyScopes(KEY_PERMISSIONS)).toBeNull();
    expect(
      keyScopeRefusalMessage(refuseUserKeyScopes(["apiKeys:manage"])!),
    ).toBe('Only a person signed in may use "apiKeys:manage"');
    expect(refuseAgentKeyScopes(PLATFORM_AGENT_KEY_SCOPES)).toBeNull();
    expect(
      refuseAgentKeyScopes({ itself: ["artifacts:read"], subAgents: [] }),
    ).toBeNull();
    expect(
      keyScopeRefusalMessage(
        refuseAgentKeyScopes({
          itself: ["connections:manage"],
          subAgents: [],
        })!,
      ),
    ).toBe('An agent may never hold "connections:manage"');
    expect(
      refuseAgentKeyScopes({ itself: [], subAgents: ["skills:manage"] }),
    ).toMatchObject({ reason: "agentNeverHolds", permission: "skills:manage" });
  });
});
