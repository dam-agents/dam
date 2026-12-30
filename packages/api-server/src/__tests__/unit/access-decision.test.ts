// TEST_OVERVIEW: the one decision access is answered by (ADR-141 to ADR-143), checked as a whole: for every permission, which principals holding which credentials it allows on an Agent, a sub-agent, an account, the install, an Environment and an artifact, printed to a file a reviewer reads line by line; the rules that keep any Agent from gaining reach, and those that keep a share list to reading what it shares, each stated as its own test.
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
  type ArtifactResource,
  type Authenticated,
  type EnvironmentResource,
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
  restricted: false,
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
const environmentOf = (
  agent: AgentResource,
  id: string,
  members: { emails?: string[]; agents?: string[] } = {},
): EnvironmentResource => ({
  kind: "environment",
  id,
  agent,
  members: { emails: members.emails ?? [], agents: members.agents ?? [] },
});
const prOne = environmentOf(builder, "pr-1", {
  emails: ["jo@example.test"],
  agents: ["kims-agent"],
});
const prTwo = environmentOf(builder, "pr-2");
const testersEnvironment = environmentOf(tester, "pr-3");
const artifactOf = (
  holder: AgentResource | AccountResource,
  visibility: ArtifactResource["visibility"],
  viewers: string[],
  agents: { viewing?: string[]; editing?: string[] } = {},
): ArtifactResource => ({
  kind: "artifact",
  id: `artifact-${visibility}-${viewers.length}`,
  holder,
  visibility,
  viewers,
  viewingAgents: agents.viewing ?? [],
  editingAgents: agents.editing ?? [],
});
const report = artifactOf(builder, "restricted", ["jo@example.test"]);
const sharedReport = artifactOf(builder, "restricted", [], {
  viewing: ["kims-agent"],
  editing: ["kims-agent"],
});
const draft = artifactOf(builder, "private", ["jo@example.test"]);
const notes = artifactOf(builder, "restricted", []);
const actingPrOne = environmentOf(actingBuilder, "pr-4", {
  emails: ["ben@example.test"],
});
const actingReport = artifactOf(actingBuilder, "restricted", []);
const adasOwn = artifactOf(ada, "restricted", []);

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
const kimsAgentKey: Authenticated = {
  principal: { kind: "agent", id: "kims-agent", account: kimsAccount },
  credential: {
    kind: "agentKey",
    id: "kims-agent-key",
    scopes: PLATFORM_AGENT_KEY_SCOPES,
  },
};
const jo = user("jo", { email: "jo@example.test" });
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
  "Ada, signed in, on an Environment of her Agent": [
    signedIn(user("ada")),
    prOne,
  ],
  "Ben, signed in, an editor of the Agent, on its Environment": [
    signedIn(user("ben", { email: "ben@example.test" })),
    prOne,
  ],
  "the Agent's platform-issued key, on its own Environment": [
    agentKey("builder", PLATFORM_AGENT_KEY_SCOPES),
    prOne,
  ],
  "the Agent's platform-issued key, on an Environment of its sub-agent": [
    agentKey("builder", PLATFORM_AGENT_KEY_SCOPES),
    testersEnvironment,
  ],
  "a sub-agent's key with all its roles allow, on an Environment of its parent":
    [agentKey("tester", PLATFORM_AGENT_KEY_SCOPES), prOne],
  "Jo, signed in, on the Environment's list": [signedIn(jo), prOne],
  "Jo's key, on the Environment's list": [userKey(jo, KEY_PERMISSIONS), prOne],
  "Jo, signed in, on the Environment's list, on another Environment of the Agent":
    [signedIn(jo), prTwo],
  "Jo, signed in, on the Environment's list, on its Agent": [
    signedIn(jo),
    builder,
  ],
  "an Agent of another account with all its roles allow, on the Environment's list":
    [kimsAgentKey, prOne],
  "an Agent of another account on the Environment's list, on another Environment of the Agent":
    [kimsAgentKey, prTwo],
  "an Agent of another account an artifact's list lets edit, on that artifact":
    [kimsAgentKey, sharedReport],
  "an Agent of another account on the Environment's list, on its Agent": [
    kimsAgentKey,
    builder,
  ],
  "Ada, signed in, on an artifact of her Agent": [
    signedIn(user("ada")),
    report,
  ],
  "Ada, signed in, on an artifact of her own": [signedIn(user("ada")), adasOwn],
  "Ben, signed in, an editor of the Agent, on its artifact": [
    signedIn(user("ben", { email: "ben@example.test" })),
    report,
  ],
  "the Agent's platform-issued key, on its artifact": [
    agentKey("builder", PLATFORM_AGENT_KEY_SCOPES),
    report,
  ],
  "Jo, signed in, on a restricted artifact's Viewer Allowlist": [
    signedIn(jo),
    report,
  ],
  "Jo, signed in, on a restricted artifact's Viewer Allowlist, on another artifact of the Agent":
    [signedIn(jo), notes],
  "Jo, signed in, on a private artifact's Viewer Allowlist": [
    signedIn(jo),
    draft,
  ],
  "Ada, signed in, on an Environment of her Agent that acts as her": [
    signedIn(user("ada")),
    actingPrOne,
  ],
  "Ben, signed in, on the Editor List of an Agent that acts as its owner, on its artifact":
    [signedIn(user("ben", { email: "ben@example.test" })), actingReport],
  "Ben, signed in, on the Editor List and on the Environment's list of an Agent that acts as its owner":
    [signedIn(user("ben", { email: "ben@example.test" })), actingPrOne],
  "the platform-issued key of an Agent that acts as its owner, on its own Environment":
    [agentKey("builder", PLATFORM_AGENT_KEY_SCOPES), actingPrOne],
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

  // TEST_SCENARIO: a Restricted Agent carries a constraint that no role lifts. The permission that opens an Agent's network is held by nobody on it, its owner included, signed in or by key, while the owner signed in still holds the permission that only takes away, so a deny rule is added and removed there. On an Agent that is not restricted the owner holds both.
  it("gives nobody the opening permission on a Restricted Agent", () => {
    const vault: AgentResource = { ...builder, id: "vault", restricted: true };
    const scopes: Permission[] = [
      "egressAllowances:manage",
      "egressRules:manage",
    ];
    for (const owner of [signedIn(user("ada")), userKey(user("ada"), scopes)]) {
      expect(authorize(owner, "egressAllowances:manage", vault)).toMatchObject({
        allowed: false,
        denial: { reason: "restricted" },
      });
      expect(
        authorize(owner, "egressAllowances:manage", builder),
      ).toMatchObject({ allowed: true });
    }
    expect(
      authorize(signedIn(user("ada")), "egressRules:manage", vault),
    ).toMatchObject({ allowed: true });
  });

  // TEST_SCENARIO: only a person signed in acts on a Restricted Agent from outside it. A user's key is refused on the Agent, on its Environments and on its artifacts, whatever its scopes, so an Agent that acts as its owner reaches none of them; the Agent's own key still works on itself, but not for a permission that publishes, and no other Agent opens its Environment from a list.
  it("lets no key but its own act on a Restricted Agent, and no key publish", () => {
    const vault: AgentResource = { ...scratch, id: "vault", restricted: true };
    const vaultApp: EnvironmentResource = {
      kind: "environment",
      id: "vault-app",
      agent: vault,
      members: { emails: [], agents: ["builder"] },
    };
    const vaultReport = artifactOf(vault, "private", []);
    const key = userKey(user("ada"), ["sessions:read", "artifacts:read"]);
    for (const resource of [vault, vaultApp, vaultReport])
      expect(
        authorize(
          key,
          resource === vaultReport ? "artifacts:read" : "sessions:read",
          resource,
        ),
      ).toMatchObject({
        allowed: false,
        denial: { reason: "restrictedSignedInOnly" },
      });
    expect(authorize(key, "sessions:read", scratch)).toMatchObject({
      allowed: true,
    });
    expect(
      authorize(signedIn(user("ada")), "sessions:read", vault),
    ).toMatchObject({ allowed: true });

    const itself = agentKey("vault", {
      itself: ["artifacts:manage", "skillPublish:manage"],
      subAgents: [],
    });
    expect(authorize(itself, "artifacts:manage", vault)).toMatchObject({
      allowed: true,
    });
    expect(authorize(itself, "skillPublish:manage", vault)).toMatchObject({
      allowed: false,
      denial: { reason: "restrictedSignedInOnly" },
    });
    expect(
      authorize(signedIn(user("ada")), "skillPublish:manage", vault),
    ).toMatchObject({ allowed: true });

    expect(
      rolesOn({ kind: "agent", id: "builder", account: ada }, vaultApp),
    ).toEqual([]);
  });

  // TEST_SCENARIO: the constraint only takes away, and it is read after the roles: whoever holds no right on a Restricted Agent is told so, not that the Agent is restricted, so the refusal shows nothing the caller could not see before.
  it("tells a caller with no right there its own reason first", () => {
    const vault: AgentResource = { ...builder, id: "vault", restricted: true };
    expect(
      authorize(
        signedIn(user("ben", { email: "ben@example.test" })),
        "egressAllowances:manage",
        vault,
      ),
    ).toMatchObject({ allowed: false, denial: { reason: "roleLacks" } });
    expect(
      authorize(signedIn(user("kim")), "egressAllowances:manage", vault),
    ).toMatchObject({ allowed: false, denial: { reason: "noRole" } });
  });
});

describe("the share lists", () => {
  // TEST_SCENARIO: a person on an Environment's list or on a restricted artifact's Viewer Allowlist holds `viewer` on that one resource, and no role on the Agent or on another Environment or artifact of it; a private artifact's list names nobody, and a key, which carries no email, matches no list.
  it("give a person `viewer` on what they share, and nothing else", () => {
    const joSignedIn = signedIn(jo).principal;
    expect(rolesOn(joSignedIn, prOne)).toEqual(["viewer"]);
    expect(rolesOn(joSignedIn, report)).toEqual(["viewer"]);
    for (const other of [builder, prTwo, notes, draft, tester, ada])
      expect(rolesOn(joSignedIn, other), other.kind).toEqual([]);
    expect(allowedIn("Jo's key, on the Environment's list")).toEqual([]);
    expect(
      allowedIn(
        "Jo, signed in, on the Environment's list, on another Environment of the Agent",
      ),
    ).toEqual([]);
    expect(
      allowedIn("Jo, signed in, on the Environment's list, on its Agent"),
    ).toEqual([]);
    expect(
      allowedIn(
        "Jo, signed in, on a restricted artifact's Viewer Allowlist, on another artifact of the Agent",
      ),
    ).toEqual([]);
    expect(
      allowedIn("Jo, signed in, on a private artifact's Viewer Allowlist"),
    ).toEqual([]);
  });

  // TEST_SCENARIO: an Agent an artifact's list lets edit reads and publishes that artifact; on a private one, or one of a Restricted Agent, the list gives nothing.
  it("let an Agent an artifact's list names read and publish that artifact", () => {
    const { principal } = kimsAgentKey;
    expect(rolesOn(principal, sharedReport)).toEqual(["viewer", "contributor"]);
    expect(
      rolesOn(principal, { ...sharedReport, visibility: "private" }),
    ).toEqual([]);
    expect(
      rolesOn(principal, {
        ...sharedReport,
        holder: { ...builder, restricted: true },
      }),
    ).toEqual([]);
  });

  // TEST_SCENARIO: an Agent of another account named on an Environment's list opens that Environment and nothing more: no other permission there, no role on another Environment of the Agent or on the Agent itself.
  it("let an Agent of another account open what lists it and nothing more", () => {
    expect(rolesOn(kimsAgentKey.principal, prOne)).toEqual(["viewer"]);
    expect(
      allowedIn(
        "an Agent of another account with all its roles allow, on the Environment's list",
      ),
    ).toEqual(["appAddresses:read", "sharedArtifacts:read"]);
    expect(
      allowedIn(
        "an Agent of another account on the Environment's list, on another Environment of the Agent",
      ),
    ).toEqual([]);
    expect(
      allowedIn(
        "an Agent of another account on the Environment's list, on its Agent",
      ),
    ).toEqual([]);
  });

  // TEST_SCENARIO: `viewer` includes only reads, so no share list gives any permission that changes a resource; on what it shares, a listed person is allowed no `manage` permission at all.
  it("give no permission that changes anything", () => {
    expect(ROLES.viewer.filter((p) => !p.endsWith(":read"))).toEqual([]);
    for (const situation of [
      "Jo, signed in, on the Environment's list",
      "Jo, signed in, on a restricted artifact's Viewer Allowlist",
      "an Agent of another account with all its roles allow, on the Environment's list",
    ])
      expect(
        allowedIn(situation).filter((p) => p.endsWith(":manage")),
        situation,
      ).toEqual([]);
  });

  // TEST_SCENARIO: builder acts as Ada and its stored Editor List still names Ben. On its Environments and artifacts Ben holds no editor role either: on an artifact he is allowed nothing, and on an Environment whose list names him he is a viewer and nothing more. Ada keeps everything as owner, and builder still opens its own Environment.
  it("make nobody an editor of what an Agent that acts as its owner holds", () => {
    const ben = signedIn(user("ben", { email: "ben@example.test" })).principal;
    expect(rolesOn(ben, actingReport)).toEqual([]);
    expect(rolesOn(ben, actingPrOne)).toEqual(["viewer"]);
    expect(
      allowedIn(
        "Ben, signed in, on the Editor List of an Agent that acts as its owner, on its artifact",
      ),
    ).toEqual([]);
    expect(
      allowedIn(
        "Ben, signed in, on the Editor List and on the Environment's list of an Agent that acts as its owner",
      ),
    ).toEqual([...ROLES.viewer].sort());
    expect(
      allowedIn(
        "Ada, signed in, on an Environment of her Agent that acts as her",
      ),
    ).toEqual(allowedIn("Ada, signed in, on an Environment of her Agent"));
    expect(
      allowedIn(
        "the platform-issued key of an Agent that acts as its owner, on its own Environment",
      ),
    ).toContain("appAddresses:read");
  });

  // TEST_SCENARIO: the owner, an editor and the Agent itself open the Agent's Environments by their roles, and its parent does not; at the share link only the owner reads an artifact without being on its list, not an editor and not the Agent.
  it("open an Environment to the Agent's own people, and a share link to its owner", () => {
    const opens = (situation: string) =>
      allowedIn(situation).includes("appAddresses:read");
    expect(opens("Ada, signed in, on an Environment of her Agent")).toBe(true);
    expect(
      opens("Ben, signed in, an editor of the Agent, on its Environment"),
    ).toBe(true);
    expect(
      opens("the Agent's platform-issued key, on its own Environment"),
    ).toBe(true);
    expect(
      opens(
        "the Agent's platform-issued key, on an Environment of its sub-agent",
      ),
    ).toBe(false);
    expect(
      opens(
        "a sub-agent's key with all its roles allow, on an Environment of its parent",
      ),
    ).toBe(false);
    const reads = (situation: string) =>
      allowedIn(situation).includes("shareLinks:read");
    expect(reads("Ada, signed in, on an artifact of her Agent")).toBe(true);
    expect(reads("Ada, signed in, on an artifact of her own")).toBe(true);
    expect(
      reads("Ben, signed in, an editor of the Agent, on its artifact"),
    ).toBe(false);
    expect(reads("the Agent's platform-issued key, on its artifact")).toBe(
      false,
    );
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

  // TEST_SCENARIO: the changes an editor may make are exactly working with the Agent: talking to it, renaming its sessions, asking its owner for a secret or a network rule for it, its files, starting and stopping it, disabling and enabling it, making, renaming and deleting its sub-agents, answering and stopping them, its work, publishing a skill it made as the Agent may, and leaving it. Everything that changes what the Agent holds or who reaches it is the owner's: a new one fails here until a person has decided it is not.
  it("let an editor change only the closed list of working with the Agent", () => {
    expect(ROLES.editor.filter((p) => p.endsWith(":manage"))).toEqual([
      "agents:manage",
      "artifacts:manage",
      "availability:manage",
      "chatForms:manage",
      "editorship:manage",
      "apps:manage",
      "files:manage",
      "lifecycle:manage",
      "ownerRequests:manage",
      "schedules:manage",
      "sessionMessages:manage",
      "sessions:manage",
      "skillPublish:manage",
      "skills:manage",
    ]);
    for (const p of [
      "approvals:manage",
      "channels:manage",
      "connections:manage",
      "credentialInjection:manage",
      "editors:manage",
      "egressRules:manage",
      "appMembers:manage",
      "envVars:manage",
      "grantScopes:manage",
      "harnessConfig:manage",
      "spendLimits:manage",
      "terminal:manage",
    ] as const)
      expect(grants(ROLES.editor, p), p).toBe(false);
  });

  // TEST_SCENARIO: the changes an Agent's key could ever be allowed to make are exactly the Agent's own work: its sub-agents, which it makes, renames and deletes, its artifacts, Environments, schedules and skills, renaming its own sessions and sending a message from one of them into another, asking its owner for a secret or a network rule, which only the owner's answer writes, and a pull request that adds a skill it made to a GitHub source, which its own machine opens with the GitHub access it already holds; and on its sub-agents, driving their work: their sessions and their titles, asking their owner for their secrets and network rules, files, machine, starting and stopping them, and their schedules. On its sub-agents it also grants and takes back Connections and network rules, and sets a daily spend limit, the three changes there that are not their work: the service that writes each holds every grant to what the granting principal itself holds, and refuses an Agent every other write under those permissions, so none of them grants reach by itself. A sub-agent's calls count against every limit of the parent that pays for them, whatever limit the sub-agent has, and only a person continues past a limit, which takes `approvals:manage`. On a sub-agent it manages no Agents, since sub-agents are one level deep, and no role of an Agent disables or enables one, which only a person does. A new one fails here until a person has read every procedure that asks for it, and what each sets off, and adds it.
  it("let an Agent's key change only the closed list of the Agent's own work", () => {
    const changes = (role: "agent" | "parentAgent") =>
      ROLES[role].filter((p) => p.endsWith(":manage"));
    expect(changes("agent")).toEqual([
      "agents:manage",
      "artifacts:manage",
      "apps:manage",
      "ownerRequests:manage",
      "schedules:manage",
      "sessionMessages:manage",
      "skillPublish:manage",
      "skills:manage",
    ]);
    expect(changes("parentAgent")).toEqual([
      "connections:manage",
      "egressRules:manage",
      "files:manage",
      "lifecycle:manage",
      "ownerRequests:manage",
      "schedules:manage",
      "sessionMessages:manage",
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
