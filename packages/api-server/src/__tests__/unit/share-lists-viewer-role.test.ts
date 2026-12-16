// TEST_OVERVIEW: the share lists decide through the one access decision, as a `viewer` role on what they share, and nobody gains or loses access by it. The decisions each site made before, copied here unchanged as the oracle, are compared with the decisions the sites make now, in every situation built from these: an Owning Agent on its own, a sub-agent, or one that acts as its owner, whose Editor List makes nobody its editor; a person signed in as the owner, an editor or someone else, with a verified email or none, in any letter case; the Agent's own key, its sub-agent's, its parent's, the Environment's own, another Agent of the same owner and an Agent of another owner; each list empty or naming people and Agents; an artifact private, restricted or public, with an Agent, without one, or with one that is gone. The sites are the Environment gate for people (its addresses, its OAuth clients and its sockets, and the front door on the share host, which all decide alike) and for Agents, the list of Environments shared with an Agent, and the share host for an artifact.
import {
  accountOfUser,
  authorize,
  type AgentPrincipal,
  type AgentResource,
  type Authenticated,
} from "api-server-api";
import { describe, expect, it } from "vitest";
import {
  artifactResource,
  decideSharedView,
} from "../../modules/artifact-library/domain/viewer-access.js";
import type { ShareSession } from "../../modules/artifact-library/domain/share-session.js";
import {
  decideAccess,
  decideAgentAccess,
  sharedWithAgent,
  type AccessDecision,
  type AgentVisitor,
  type EnvironmentSession,
  type GateVisitor,
} from "../../modules/environments/domain/gate.js";
import { createEnvironmentResources } from "../../modules/environments/services/environment-resource.js";

/* UNIT_BOUNDARY_DESCRIPTION: the decisions of each site before the lists became a role, copied unchanged from the code they replaced, as the oracle the new decisions are held to. */
const before = {
  effectiveAccess(...lists: readonly (readonly string[])[]): string[] {
    const normalize = (e: string) => e.trim().toLowerCase();
    return [...new Set(lists.flat().map(normalize))];
  },

  createRoleOpens(
    agentResource: (agentId: string) => Promise<AgentResource | null>,
  ): (owningAgentId: string, visitor: GateVisitor) => Promise<boolean> {
    return async (owningAgentId, visitor) => {
      const agent = await agentResource(owningAgentId);
      if (agent === null) return false;
      const person: Authenticated = {
        principal: {
          kind: "user",
          id: visitor.sub,
          verifiedEmail: visitor.email?.trim().toLowerCase() || null,
          operator: false,
        },
        credential: { kind: "session" },
      };
      return authorize(person, "apps:read", agent).allowed;
    };
  },

  async decideAccess(
    opensByRole: (visitor: GateVisitor) => Promise<boolean>,
    members: readonly string[],
    session: EnvironmentSession | null,
    address: string,
  ): Promise<AccessDecision> {
    if (!session || session.address !== address)
      return { allow: false, reason: "not-signed-in" };
    if (await opensByRole({ sub: session.sub, email: session.email }))
      return { allow: true };
    const email = session.email?.trim().toLowerCase();
    if (email && members.includes(email)) return { allow: true };
    return { allow: false, reason: "not-allowed" };
  },

  decideAgentAccess(
    record: { owningAgentId: string },
    memberAgents: readonly string[],
    visitor: { agentId: string } | null,
  ): AccessDecision {
    if (!visitor) return { allow: false, reason: "not-allowed" };
    if (visitor.agentId === record.owningAgentId) return { allow: true };
    if (memberAgents.includes(visitor.agentId)) return { allow: true };
    return { allow: false, reason: "not-allowed" };
  },

  /* UNIT_BOUNDARY_DESCRIPTION: the filter `shared()` ran over the Environments the members' query returned, those whose lists name the Agent: it dropped the Agent's own, and one whose Agent the directory did not know. */
  sharedWith(
    agentId: string,
    record: { owningAgentId: string },
    listed: boolean,
    described: boolean,
  ): boolean {
    return listed && record.owningAgentId !== agentId && described;
  },

  decideRestrictedView(
    artifact: { owner: string },
    session: ShareSession,
    viewers: readonly string[],
  ): "allow" | "deny" {
    if (session.sub === artifact.owner) return "allow";
    if (!session.emailVerified || session.email === null) return "deny";
    return viewers.includes(session.email.trim().toLowerCase())
      ? "allow"
      : "deny";
  },
};

const ADA = "ada";
const KIM = "kim";
const account = (owner: string) => ({
  kind: "account" as const,
  id: accountOfUser(owner),
  owner,
});
const agentOf = (
  id: string,
  owner: string,
  parent: string | null,
  editors: string[] = [],
  actsAsOwner = false,
): AgentResource => ({
  kind: "agent",
  id,
  account: account(owner),
  parent,
  editors,
  actsAsOwner,
  restricted: false,
});

/* UNIT_BOUNDARY_DESCRIPTION: Ada's Agents: `lead`, `builder` that owns the Environment `pr-1` (on its own, or as a sub-agent of `lead`), with Ben on its Editor List, its sub-agent `tester`, and `scratch`; and Kim's Agent `kims`. */
const owningVariants = {
  "builder on its own": agentOf("builder", ADA, null, ["ben@example.test"]),
  "builder a sub-agent of lead": agentOf("builder", ADA, "lead", [
    "ben@example.test",
  ]),
  "builder acting as Ada": agentOf(
    "builder",
    ADA,
    null,
    ["ben@example.test"],
    true,
  ),
};
const otherAgents: Record<string, AgentResource> = {
  lead: agentOf("lead", ADA, null),
  tester: agentOf("tester", ADA, "builder"),
  "pr-1": agentOf("pr-1", ADA, "builder"),
  scratch: agentOf("scratch", ADA, null),
  kims: agentOf("kims", KIM, null),
};
const RECORD = { agentId: "pr-1", owningAgentId: "builder" };
const ADDRESS = "app-pr-1";

const EMAIL_LISTS = [
  [],
  ["kim@example.test"],
  ["Mo@Example.test "],
  ["kim@example.test", "ada@example.test"],
  ["ben@example.test"],
];
const AGENT_LISTS = [[], ["scratch"], ["kims"], ["tester", "lead"], ["pr-1"]];
const AGENT_WIDE_AGENT_LISTS = [[], ["kims"], ["builder"], ["lead"]];

const PEOPLE: GateVisitor[] = [
  { sub: ADA, email: "ada@example.test" },
  { sub: ADA, email: null },
  { sub: "ben", email: "Ben@Example.test" },
  { sub: "ben", email: null },
  { sub: KIM, email: " kim@example.test" },
  { sub: KIM, email: null },
  { sub: "mo", email: "mo@example.test" },
  { sub: "jo", email: "jo@example.test" },
];
const KEYS: (AgentVisitor | null)[] = [
  { agentId: "builder", ownerSub: ADA },
  { agentId: "tester", ownerSub: ADA },
  { agentId: "lead", ownerSub: ADA },
  { agentId: "pr-1", ownerSub: ADA },
  { agentId: "scratch", ownerSub: ADA },
  { agentId: "kims", ownerSub: KIM },
  null,
];

interface Lists {
  agentEmails: readonly string[];
  environmentEmails: readonly string[];
  agentAgents: readonly string[];
  environmentAgents: readonly string[];
}

function* everyList(): Generator<Lists> {
  for (const agentEmails of EMAIL_LISTS)
    for (const environmentEmails of EMAIL_LISTS)
      for (const agentAgents of AGENT_WIDE_AGENT_LISTS)
        for (const environmentAgents of AGENT_LISTS)
          yield {
            agentEmails,
            environmentEmails,
            agentAgents,
            environmentAgents,
          };
}

function* everyEnvironment() {
  for (const [variant, owning] of Object.entries(owningVariants))
    for (const lists of everyList()) {
      const agents: Record<string, AgentResource> = {
        ...otherAgents,
        builder: owning,
      };
      const agentResource = async (id: string) => agents[id] ?? null;
      const environmentResource = createEnvironmentResources({
        agentResource,
        members: {
          ofAgent: async () => [...lists.agentEmails],
          ofEnvironment: async () => [...lists.environmentEmails],
          agentsOfAgent: async () => [...lists.agentAgents],
          agentsOfEnvironment: async () => [...lists.environmentAgents],
        },
      });
      yield {
        situation: `${variant}, lists ${JSON.stringify(lists)}`,
        lists,
        agentResource,
        environmentResource,
      };
    }
}

const sessionOf = (
  visitor: GateVisitor,
  address = ADDRESS,
): EnvironmentSession => ({
  ...visitor,
  address,
  shareSession: "share-1",
  createdAt: 0,
});

describe("the Environment gate, for a person", () => {
  // TEST_SCENARIO: at an address, its OAuth clients, its sockets and the front door, every person with a session for the address, for another address, or with none, is let in or refused, with the same reason, exactly as before, for every Owning Agent and every content of the four lists.
  it("decides every person as before, for every list", async () => {
    let compared = 0;
    for (const env of everyEnvironment()) {
      const roleOpens = before.createRoleOpens(env.agentResource);
      const members = before.effectiveAccess(
        env.lists.agentEmails,
        env.lists.environmentEmails,
      );
      const environment = await env.environmentResource(RECORD);
      const sessions = [
        ...PEOPLE.map((p) => sessionOf(p)),
        sessionOf(PEOPLE[0]!, "app-pr-2"),
        null,
      ];
      for (const session of sessions) {
        const old = await before.decideAccess(
          (visitor) => roleOpens(RECORD.owningAgentId, visitor),
          members,
          session,
          ADDRESS,
        );
        expect(
          decideAccess(environment, session, ADDRESS),
          `${env.situation}, ${JSON.stringify(session)}`,
        ).toEqual(old);
        compared++;
      }
    }
    expect(compared).toBeGreaterThan(5000);
  });
});

describe("the Environment gate, for an Agent", () => {
  // TEST_SCENARIO: an Agent at an address by its key, its sockets included, is let in or refused exactly as before, for every Agent: the Owning Agent, its sub-agent, its parent, the Environment itself, another Agent of the owner and an Agent of another owner, each listed or not, and a key that names no Agent.
  it("decides every Agent as before, for every list", async () => {
    let compared = 0;
    for (const env of everyEnvironment()) {
      const memberAgents = [
        ...env.lists.agentAgents,
        ...env.lists.environmentAgents,
      ];
      const environment = await env.environmentResource(RECORD);
      for (const key of KEYS) {
        expect(
          decideAgentAccess(environment, key),
          `${env.situation}, ${JSON.stringify(key)}`,
        ).toEqual(before.decideAgentAccess(RECORD, memberAgents, key));
        compared++;
      }
    }
    expect(compared).toBeGreaterThan(4000);
  });
});

describe("the Environments shared with an Agent", () => {
  // TEST_SCENARIO: the Environments listed as shared with an Agent are the same as before, for every Agent and every list: those whose lists name the Agent, never its own.
  it("lists for every Agent what it listed before", async () => {
    for (const env of everyEnvironment()) {
      const environment = (await env.environmentResource(RECORD))!;
      for (const key of KEYS) {
        if (key === null) continue;
        const agent: AgentPrincipal = {
          kind: "agent",
          id: key.agentId,
          account: account(key.ownerSub),
        };
        const listed =
          env.lists.agentAgents.includes(key.agentId) ||
          env.lists.environmentAgents.includes(key.agentId);
        expect(
          sharedWithAgent(agent, environment),
          `${env.situation}, ${key.agentId}`,
        ).toBe(before.sharedWith(key.agentId, RECORD, listed, true));
      }
    }
  });
});

describe("an Environment of an Agent that acts as its owner", () => {
  // TEST_SCENARIO: builder acts as Ada, and its stored Editor List still names Ben. Ben is refused at its Environment unless a list of the Environment names him, as the oracle above also holds; Ada and builder itself still get in.
  it("opens to no one from the Editor List", async () => {
    const acting = owningVariants["builder acting as Ada"];
    const environmentOf = (emails: string[]) =>
      createEnvironmentResources({
        agentResource: async (id) => (id === "builder" ? acting : null),
        members: {
          ofAgent: async () => [],
          ofEnvironment: async () => emails,
          agentsOfAgent: async () => [],
          agentsOfEnvironment: async () => [],
        },
      })(RECORD);
    const ben = sessionOf({ sub: "ben", email: "ben@example.test" });
    expect(decideAccess(await environmentOf([]), ben, ADDRESS)).toEqual({
      allow: false,
      reason: "not-allowed",
    });
    expect(
      decideAccess(await environmentOf(["ben@example.test"]), ben, ADDRESS),
    ).toEqual({ allow: true });
    expect(
      decideAccess(
        await environmentOf([]),
        sessionOf({ sub: ADA, email: null }),
        ADDRESS,
      ),
    ).toEqual({ allow: true });
    expect(
      decideAgentAccess(await environmentOf([]), {
        agentId: "builder",
        ownerSub: ADA,
      }),
    ).toEqual({ allow: true });
  });
});

describe("an Environment whose Agent is gone", () => {
  // TEST_SCENARIO: an Environment whose Owning Agent no longer exists is no resource and opens to nobody: its owner did not open it before either, and the people and Agents on its lists, whom the lists alone let in until the Environment was deleted with its Agent, are refused now too.
  it("opens to nobody", async () => {
    const environmentResource = createEnvironmentResources({
      agentResource: async () => null,
      members: {
        ofAgent: async () => ["kim@example.test"],
        ofEnvironment: async () => [],
        agentsOfAgent: async () => ["kims"],
        agentsOfEnvironment: async () => [],
      },
    });
    const environment = await environmentResource(RECORD);
    expect(environment).toBeNull();
    for (const person of PEOPLE)
      expect(decideAccess(environment, sessionOf(person), ADDRESS)).toEqual({
        allow: false,
        reason: "not-allowed",
      });
    for (const key of KEYS)
      expect(decideAgentAccess(environment, key).allow).toBe(false);
  });
});

const SHARE_SESSIONS: ShareSession[] = [
  { sub: ADA, email: "ada@example.test", emailVerified: true, createdAt: 0 },
  { sub: ADA, email: "ada@example.test", emailVerified: false, createdAt: 0 },
  { sub: ADA, email: null, emailVerified: true, createdAt: 0 },
  { sub: "ben", email: "BEN@example.test", emailVerified: true, createdAt: 0 },
  { sub: "ben", email: "ben@example.test", emailVerified: false, createdAt: 0 },
  { sub: KIM, email: " kim@example.test", emailVerified: true, createdAt: 0 },
  { sub: KIM, email: "kim@example.test", emailVerified: false, createdAt: 0 },
  { sub: "jo", email: "jo@example.test", emailVerified: true, createdAt: 0 },
];
const VIEWER_LISTS = [
  [],
  ["kim@example.test"],
  ["ben@example.test"],
  ["kim@example.test", "jo@example.test"],
  ["ada@example.test"],
];
const HOLDERS: Record<
  string,
  { agentId: string | null; agent: AgentResource | null }
> = {
  "of the owner's own": { agentId: null, agent: null },
  "made by builder": {
    agentId: "builder",
    agent: owningVariants["builder on its own"],
  },
  "made by builder acting as Ada": {
    agentId: "builder",
    agent: owningVariants["builder acting as Ada"],
  },
  "made by an Agent that is gone": { agentId: "gone", agent: null },
};

describe("the share host, for an artifact", () => {
  // TEST_SCENARIO: a restricted artifact, and the live view of a public page, the two the share host decides on, are opened or refused for every person exactly as before, whatever Agent made the artifact and whatever its Viewer Allowlist holds; an editor of that Agent is let in only from the list.
  it("decides every person as before, for every list", () => {
    let compared = 0;
    for (const visibility of ["restricted", "public"] as const)
      for (const [holder, { agentId, agent }] of Object.entries(HOLDERS))
        for (const viewers of VIEWER_LISTS)
          for (const session of SHARE_SESSIONS) {
            const row = { id: "a1", owner: ADA, agentId, visibility };
            expect(
              decideSharedView(artifactResource(row, agent, viewers), session),
              `${visibility}, ${holder}, ${JSON.stringify(viewers)}, ${JSON.stringify(session)}`,
            ).toBe(before.decideRestrictedView(row, session, viewers));
            compared++;
          }
    expect(compared).toBe(2 * 4 * 5 * 8);
  });

  // TEST_SCENARIO: a private artifact, which the share host answers as not found before it decides anything, opens there to its owner alone: its Viewer Allowlist, kept while it is private, names no viewer.
  it("lets nobody but the owner read a private artifact from its list", () => {
    for (const { agentId, agent } of Object.values(HOLDERS))
      for (const viewers of VIEWER_LISTS)
        for (const session of SHARE_SESSIONS) {
          const row = {
            id: "a1",
            owner: ADA,
            agentId,
            visibility: "private" as const,
          };
          expect(
            decideSharedView(artifactResource(row, agent, viewers), session),
          ).toBe(session.sub === ADA ? "allow" : "deny");
        }
  });
});
