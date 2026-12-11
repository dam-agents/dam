// TEST_OVERVIEW: An Agent's owner names Agent Editors by email on its Editor List. An editor finds the Agent through their verified email, listed apart from their own agents and marked with who owns it; anyone else does not find it at all. Only the owner changes the list, the owner's own email cannot go on it, and an editor can take themselves off. Each change tells the people it adds or removes. An Agent that acts as its owner on the platform is never shared: a list that names anyone is refused under the Agent's grant lock, a name already on its list makes nobody its editor, and its owner reads who the release took off it.
import { afterEach, describe, expect, it } from "vitest";
import {
  ALL_PERMISSIONS,
  grants,
  ROLES,
  type Authenticated,
  type RemovedAgentEditor,
} from "api-server-api";
import type { Subscription } from "rxjs";
import { parseInfraAgent } from "../../modules/agents/infrastructure/agent-mappers.js";
import type { AgentEditorsRepository } from "../../modules/agents/infrastructure/agent-editors-repository.js";
import { events$, EventType, type DomainEvent } from "../../events.js";
import {
  memoryParents,
  stubAgentsService,
  unused,
  type AgentsDeps,
} from "../helpers/agents-service-stub.js";
import { signedIn } from "../helpers/caller-context.js";

const infra = (id: string, owner: string, restricted = false) =>
  parseInfraAgent({
    metadata: {
      name: id,
      labels: { "agent-platform.ai/owner": owner },
      ...(restricted
        ? { annotations: { "agent-platform.ai/restricted": "true" } }
        : {}),
    },
    spec: { name: id, image: "example.com/agent:latest" },
  });

const AGENTS = [
  infra("alice-bot", "alice"),
  infra("alice-other", "alice"),
  infra("bob-bot", "bob"),
  infra("vault", "dana", true),
];

const OWNS = ALL_PERMISSIONS.filter((p) => p !== "install:manage");

/* UNIT_BOUNDARY_DESCRIPTION: what an editor is told they may do on a sub-agent of a Shared Agent: every permission the editor role includes, a read included in a manage it lists. */
const EDITS_BELOW = ALL_PERMISSIONS.filter((p) => grants(ROLES.editor, p));

/* UNIT_BOUNDARY_DESCRIPTION: what an editor is told they may do on a Shared Agent itself: the same, without renaming and deleting it. Those are decided on what holds the Agent, its account, where only the owner has a role. */
const EDITS = EDITS_BELOW.filter((p) => p !== "agents:manage");

const EMAILS: Record<string, string> = {
  alice: "alice@example.com",
  bob: "bob@example.com",
};

function inMemoryEditors(
  initial: Record<string, string[]>,
  removed: Record<string, RemovedAgentEditor[]> = {},
): AgentEditorsRepository {
  const lists = new Map(Object.entries(initial));
  const listOf = (id: string) => [...(lists.get(id) ?? [])];
  return {
    list: async (id) => listOf(id),
    listMany: async (ids) => new Map(ids.map((id) => [id, listOf(id)])),
    agentIdsFor: async (email) =>
      [...lists].filter(([, l]) => l.includes(email)).map(([id]) => id),
    async replace(id, emails) {
      const before = listOf(id);
      lists.set(id, [...emails]);
      return {
        editors: [...emails],
        added: emails.filter((e) => !before.includes(e)),
        removed: before.filter((e) => !emails.includes(e)),
      };
    },
    async remove(id, email) {
      const before = listOf(id);
      lists.set(
        id,
        before.filter((e) => e !== email),
      );
      return before.includes(email);
    },
    deleteForAgent: async () => [],
    listAgentIds: async () => [...lists.keys()],
    listRemoved: async (id) => removed[id] ?? [],
  };
}

function serviceFor(
  caller: Authenticated,
  editors: AgentEditorsRepository,
  parents: Record<string, string> = {},
  grants: {
    actingAsOwner?: readonly string[];
    grantLock?: AgentsDeps["grantLock"];
  } = {},
) {
  const sub = caller.principal.id;
  return stubAgentsService(undefined, {
    owner: sub,
    actor: sub,
    viewer: caller,
    editors,
    actingAsOwner: async (ids) =>
      new Set(ids.filter((id) => grants.actingAsOwner?.includes(id))),
    ...(grants.grantLock ? { grantLock: grants.grantLock } : {}),
    parents: memoryParents(parents),
    resolveUserEmail: async (sub) => EMAILS[sub] ?? null,
    repo: unused<AgentsDeps["repo"]>({
      list: async (owner) => AGENTS.filter((a) => a.owner === owner),
      get: async (id, owner) =>
        AGENTS.find((a) => a.id === id && (!owner || a.owner === owner)) ??
        null,
      isOwnedBy: async (id, owner) =>
        AGENTS.some((a) => a.id === id && a.owner === owner),
    }),
    agentEnvRepo: unused<AgentsDeps["agentEnvRepo"]>({
      list: async () => [],
      listMany: async (ids) => new Map(ids.map((id) => [id, []])),
    }),
    contributionsProgress: unused<AgentsDeps["contributionsProgress"]>({
      status: async () => {
        throw new Error("no runtime");
      },
      statusMany: async () => new Map(),
    }),
    runtimeMutator: unused(),
  }).agents;
}

const ALICE = signedIn("alice", { email: "alice@example.com" });
const BOB = signedIn("bob", { email: "bob@example.com" });
const CAROL = signedIn("carol", { email: "carol@example.com" });

let subscription: Subscription | undefined;
afterEach(() => subscription?.unsubscribe());

function recordEvents(): DomainEvent[] {
  const seen: DomainEvent[] = [];
  subscription = events$().subscribe((e) => seen.push(e));
  return seen;
}

describe("listing agents with their access", () => {
  // TEST_SCENARIO: The CLI asks for "mine" and must see exactly the agents the caller owns. The app asks for "all" and also gets the agents shared with the caller, each marked as an editor's, with the owner's email for the "Owned by" line.
  it("adds the agents shared with the caller only when asked for all", async () => {
    const editors = inMemoryEditors({
      "alice-bot": ["bob@example.com", "carol@example.com"],
    });

    const mine = await serviceFor(BOB, editors).listWithAccess("mine");
    expect(mine.map((l) => [l.agent.id, l.access])).toEqual([
      ["bob-bot", { role: "owner", editors: [], permissions: OWNS }],
    ]);

    const all = await serviceFor(BOB, editors).listWithAccess("all");
    expect(all.map((l) => [l.agent.id, l.access])).toEqual([
      ["bob-bot", { role: "owner", editors: [], permissions: OWNS }],
      [
        "alice-bot",
        {
          role: "editor",
          ownerEmail: "alice@example.com",
          editors: ["bob@example.com", "carol@example.com"],
          permissions: EDITS,
        },
      ],
    ]);
  });

  // TEST_SCENARIO: The owner sees which of their agents are shared, and with whom, on their own rows.
  it("gives the owner the editors of each of their agents", async () => {
    const editors = inMemoryEditors({ "alice-bot": ["bob@example.com"] });
    const all = await serviceFor(ALICE, editors).listWithAccess("all");
    expect(all.map((l) => [l.agent.id, l.access])).toEqual([
      [
        "alice-bot",
        { role: "owner", editors: ["bob@example.com"], permissions: OWNS },
      ],
      ["alice-other", { role: "owner", editors: [], permissions: OWNS }],
    ]);
  });

  // TEST_SCENARIO: the web UI shows a control when the list it is sent holds its permission, so the owner of a Restricted Agent must be told they lack the one that opens its network; told otherwise, they are offered an allow rule the server refuses.
  it("tells the owner of a restricted agent that they cannot open its network", async () => {
    const all = await serviceFor(
      signedIn("dana", { email: "dana@example.com" }),
      inMemoryEditors({}),
    ).listWithAccess("all");
    expect(all.map((l) => [l.agent.id, l.access])).toEqual([
      [
        "vault",
        {
          role: "owner",
          editors: [],
          permissions: OWNS.filter((p) => p !== "egressAllowances:manage"),
        },
      ],
    ]);
  });

  // TEST_SCENARIO: alice-other is a sub-agent of alice-bot, which Bob edits. Bob finds both: the Shared Agent without the right to rename or delete it, and its sub-agent, marked with its parent, with that right, since an editor of an Agent manages its sub-agents. Carol, who edits neither, finds none.
  it("adds the sub-agents of a shared agent, which its editor may rename and delete", async () => {
    const editors = inMemoryEditors({ "alice-bot": ["bob@example.com"] });
    const parents = { "alice-other": "alice-bot" };

    const all = await serviceFor(BOB, editors, parents).listWithAccess("all");
    expect(all.map((l) => [l.agent.id, l.parentId, l.access])).toEqual([
      ["bob-bot", null, { role: "owner", editors: [], permissions: OWNS }],
      [
        "alice-bot",
        null,
        {
          role: "editor",
          ownerEmail: "alice@example.com",
          editors: ["bob@example.com"],
          permissions: EDITS,
        },
      ],
      [
        "alice-other",
        "alice-bot",
        {
          role: "editor",
          ownerEmail: "alice@example.com",
          editors: [],
          permissions: EDITS_BELOW,
        },
      ],
    ]);
    expect(EDITS_BELOW).toContain("agents:manage");
    expect(EDITS).not.toContain("agents:manage");

    const carols = await serviceFor(CAROL, editors, parents).listWithAccess(
      "all",
    );
    expect(carols).toEqual([]);
  });

  // TEST_SCENARIO: The owner sees which of their agents is a sub-agent of which, and may do everything on each.
  it("marks the owner's sub-agents with their parent", async () => {
    const all = await serviceFor(ALICE, inMemoryEditors({}), {
      "alice-other": "alice-bot",
    }).listWithAccess("all");
    expect(all.map((l) => [l.agent.id, l.parentId, l.access])).toEqual([
      ["alice-bot", null, { role: "owner", editors: [], permissions: OWNS }],
      [
        "alice-other",
        "alice-bot",
        { role: "owner", editors: [], permissions: OWNS },
      ],
    ]);
  });

  // TEST_SCENARIO: An email matches only when it is verified. A person signed in with an unverified email has no editor email and finds nothing shared.
  it("shares nothing with a caller who has no verified email", async () => {
    const editors = inMemoryEditors({ "alice-bot": ["bob@example.com"] });
    const all = await serviceFor(signedIn("bob"), editors).listWithAccess(
      "all",
    );
    expect(all.map((l) => l.agent.id)).toEqual(["bob-bot"]);
  });
});

describe("reading one agent", () => {
  // TEST_SCENARIO: An editor opens the shared agent's page; anyone not on the list gets the same not-found as for an agent that does not exist.
  it("finds a shared agent for its editors and for nobody else", async () => {
    const editors = inMemoryEditors({ "alice-bot": ["bob@example.com"] });

    const asEditor = await serviceFor(BOB, editors).getWithAccess("alice-bot");
    expect(asEditor?.access).toEqual({
      role: "editor",
      ownerEmail: "alice@example.com",
      editors: ["bob@example.com"],
      permissions: EDITS,
    });
    expect(
      await serviceFor(CAROL, editors).getWithAccess("alice-bot"),
    ).toBeNull();
  });
});

describe("changing the Editor List", () => {
  // TEST_SCENARIO: The owner replaces the whole list. The audit trail and the live hints learn exactly who was added and who was removed.
  it("replaces the list and tells each added and removed person", async () => {
    const seen = recordEvents();
    const editors = inMemoryEditors({ "alice-bot": ["bob@example.com"] });

    const res = await serviceFor(ALICE, editors).setEditors("alice-bot", [
      "carol@example.com",
    ]);

    expect(res).toEqual({ ok: true, value: ["carol@example.com"] });
    expect(
      seen.filter((e) => e.type === EventType.AgentEditorsChanged),
    ).toEqual([
      {
        type: EventType.AgentEditorsChanged,
        agentId: "alice-bot",
        ownerSub: "alice",
        emails: ["carol@example.com", "bob@example.com"],
      },
    ]);
  });

  // TEST_SCENARIO: Only the owner changes the list. An editor, or anyone else, is told the agent does not exist, the same answer as for an unknown id.
  it("refuses everyone but the owner", async () => {
    const editors = inMemoryEditors({ "alice-bot": ["bob@example.com"] });
    expect(await serviceFor(BOB, editors).setEditors("alice-bot", [])).toEqual({
      ok: false,
      error: { type: "AgentNotFound" },
    });
    expect(await editors.list("alice-bot")).toEqual(["bob@example.com"]);
  });

  // TEST_SCENARIO: The owner already has every right an editor would get, so their own email on the list is a mistake to point out, not a row to store.
  it("refuses the owner's own email", async () => {
    const editors = inMemoryEditors({});
    expect(
      await serviceFor(ALICE, editors).setEditors("alice-bot", [
        "alice@example.com",
      ]),
    ).toEqual({ ok: false, error: { type: "OwnEmail" } });
  });
});

describe("leaving a shared agent", () => {
  // TEST_SCENARIO: An editor takes their own email off the list and gets the agent's name back for the "You left" message. The owner's sidebar updates through the change's hint.
  it("removes only the caller's own email", async () => {
    const seen = recordEvents();
    const editors = inMemoryEditors({
      "alice-bot": ["bob@example.com", "carol@example.com"],
    });

    expect(await serviceFor(BOB, editors).leave("alice-bot")).toEqual({
      ok: true,
      value: { name: "alice-bot" },
    });
    expect(await editors.list("alice-bot")).toEqual(["carol@example.com"]);
    expect(
      seen.filter((e) => e.type === EventType.AgentEditorsChanged),
    ).toEqual([
      {
        type: EventType.AgentEditorsChanged,
        agentId: "alice-bot",
        ownerSub: "alice",
        emails: ["bob@example.com"],
      },
    ]);
  });

  // TEST_SCENARIO: Someone who is not on the list cannot learn more by trying to leave: the answer is a refusal and nothing changes.
  it("refuses someone who is not an editor", async () => {
    const editors = inMemoryEditors({ "alice-bot": ["bob@example.com"] });
    expect(await serviceFor(CAROL, editors).leave("alice-bot")).toEqual({
      ok: false,
      error: { type: "NotAnEditor" },
    });
    expect(await editors.list("alice-bot")).toEqual(["bob@example.com"]);
  });
});

describe("an Agent that acts as its owner", () => {
  /* UNIT_BOUNDARY_DESCRIPTION: a grant lock that records which Agents' locks are held, so a test sees what a write reads under it. */
  function recordingLock() {
    const held = new Set<string>();
    const lock: AgentsDeps["grantLock"] = async (agentId, fn) => {
      held.add(agentId);
      try {
        return await fn();
      } finally {
        held.delete(agentId);
      }
    };
    return { held, lock };
  }

  // TEST_SCENARIO: alice-bot holds the platform Connection as Alice. Alice names Bob on its Editor List. The list is refused and stays empty, nobody is told of a change, and the refusal was read under alice-bot's grant lock, where a grant that makes it act as its owner is checked too.
  it("refuses a list that names anyone, under the Agent's grant lock", async () => {
    const seen = recordEvents();
    const editors = inMemoryEditors({});
    const { held, lock } = recordingLock();
    const readUnder: boolean[] = [];
    const svc = stubAgentsService(undefined, {
      owner: "alice",
      actor: "alice",
      viewer: ALICE,
      editors,
      resolveUserEmail: async (sub) => EMAILS[sub] ?? null,
      actingAsOwner: async (ids) => {
        readUnder.push(held.has("alice-bot"));
        return new Set(ids.filter((id) => id === "alice-bot"));
      },
      grantLock: lock,
      repo: unused<AgentsDeps["repo"]>({
        isOwnedBy: async (id, owner) =>
          AGENTS.some((a) => a.id === id && a.owner === owner),
      }),
    }).agents;

    expect(await svc.setEditors("alice-bot", ["bob@example.com"])).toEqual({
      ok: false,
      error: { type: "ActsAsOwner" },
    });
    expect(await editors.list("alice-bot")).toEqual([]);
    expect(readUnder).toEqual([true]);
    expect(
      seen.filter((e) => e.type === EventType.AgentEditorsChanged),
    ).toEqual([]);
  });

  // TEST_SCENARIO: Taking every editor off is always allowed, also on an Agent that acts as its owner and still lists one, as a write the checks missed could leave it. An Agent that acts as itself is shared as before.
  it("always lets the owner empty the list, and shares an Agent that acts as itself", async () => {
    const editors = inMemoryEditors({ "alice-bot": ["bob@example.com"] });
    const acting = { actingAsOwner: ["alice-bot"] };

    expect(
      await serviceFor(ALICE, editors, {}, acting).setEditors("alice-bot", []),
    ).toEqual({ ok: true, value: [] });
    expect(
      await serviceFor(ALICE, editors, {}, acting).setEditors("alice-other", [
        "carol@example.com",
      ]),
    ).toEqual({ ok: true, value: ["carol@example.com"] });
  });

  // TEST_SCENARIO: alice-bot acts as Alice and its stored list still names Bob. Bob does not find it, in the list or by its id, and does not find its sub-agent through it either: the access decision makes nobody an editor of such an Agent.
  it("makes nobody on its list an editor", async () => {
    const editors = inMemoryEditors({ "alice-bot": ["bob@example.com"] });
    const parents = { "alice-other": "alice-bot" };
    const acting = { actingAsOwner: ["alice-bot"] };

    const all = await serviceFor(BOB, editors, parents, acting).listWithAccess(
      "all",
    );
    expect(all.map((l) => l.agent.id)).toEqual(["bob-bot"]);
    expect(
      await serviceFor(BOB, editors, parents, acting).getWithAccess(
        "alice-bot",
      ),
    ).toBeNull();
    expect(
      await serviceFor(BOB, editors, parents, acting).getWithAccess(
        "alice-other",
      ),
    ).toBeNull();
  });

  // TEST_SCENARIO: The release took Bob off alice-bot. Alice reads who was taken off and when; Bob, who no longer edits it, reads nothing.
  it("tells its owner who the release took off it", async () => {
    const removed = {
      "alice-bot": [
        { email: "bob@example.com", removedAt: "2026-12-01T00:00:00.000Z" },
      ],
    };
    const editors = inMemoryEditors({}, removed);
    expect(
      await serviceFor(ALICE, editors).removedEditors("alice-bot"),
    ).toEqual(removed["alice-bot"]);
    expect(await serviceFor(BOB, editors).removedEditors("alice-bot")).toBe(
      null,
    );
  });
});
