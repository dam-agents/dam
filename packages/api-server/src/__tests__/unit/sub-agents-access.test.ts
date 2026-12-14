// TEST_OVERVIEW: who may do what with a sub-agent, through the real enforcement point over a stored table of parents: an Agent makes, renames and deletes its own sub-agents and nothing else, never itself, its parent, a sibling or another Agent's; it drives its sub-agents' work, and never disables or enables one, nor drives its parent or a sibling; a row that names a parent in another account makes nobody a parent; an editor of an Agent is an editor of its sub-agents; and a key that names less than the role allows less.
import { TRPCError } from "@trpc/server";
import {
  accountOfUser,
  PLATFORM_AGENT_KEY_SCOPES,
  ROLES,
  type Authenticated,
  type Permission,
  type Target,
} from "api-server-api";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../core/security-log.js", () => ({ securityLog: vi.fn() }));

import {
  agentKeyCaller,
  signedIn,
  userKeyCaller,
  worldEnforcement,
} from "../helpers/caller-context.js";

/* UNIT_BOUNDARY_DESCRIPTION: Ada's account: builder holds tester and checker, scratch holds probe. Kim's account holds kims and kims-sub. One row is wrong on purpose: it names Ada's builder as the parent of Kim's kims-sub, which no service writes. */
const OWNERS: Record<string, string> = {
  builder: "ada",
  tester: "ada",
  checker: "ada",
  scratch: "ada",
  probe: "ada",
  kims: "kim",
  "kims-sub": "kim",
};
const { decide } = worldEnforcement("ada", {
  ownerOf: (id) => OWNERS[id] ?? null,
  parents: {
    tester: "builder",
    checker: "builder",
    probe: "scratch",
    "kims-sub": "builder",
  },
  editors: { builder: ["ben@example.test"] },
});

const platformKey = (agentId: string, ownerSub = "ada"): Authenticated =>
  agentKeyCaller(agentId, PLATFORM_AGENT_KEY_SCOPES.itself, {
    subAgents: PLATFORM_AGENT_KEY_SCOPES.subAgents,
    ownerSub,
  });
const builder = platformKey("builder");
const tester = platformKey("tester");
const ada = signedIn("ada");
const ben = signedIn("ben", { email: "ben@example.test" });

/* UNIT_BOUNDARY_DESCRIPTION: the two places a call about an Agent is decided: renaming and deleting it, on what holds it; everything else, making a sub-agent under it included, on the Agent. */
const renameOrDelete = (agentId: string): Target => ({
  on: "holder",
  agentId,
});
const on = (agentId: string): Target => ({
  on: "agent",
  agent: { kind: "agent", agentId },
});
const mutation = { path: "test.change", type: "mutation" as const };
const query = { path: "test.read", type: "query" as const };

const answer = (
  caller: Authenticated,
  permission: Permission,
  target: Target,
): Promise<string> =>
  decide(caller, permission, target, mutation).then(
    () => "allowed",
    (err: unknown) => {
      if (!(err instanceof TRPCError)) throw err;
      return err.code;
    },
  );

describe("what an Agent may do with sub-agents", () => {
  // TEST_SCENARIO: builder renames or deletes tester. The call is decided on builder, which holds tester, and then reaches tester too.
  it("renames and deletes its own sub-agent", async () => {
    await expect(
      decide(builder, "agents:manage", renameOrDelete("tester"), mutation),
    ).resolves.toMatchObject({
      account: accountOfUser("ada"),
      agents: ["builder", "tester"],
    });
  });

  // TEST_SCENARIO: builder makes a sub-agent. The call names builder as the parent and is decided on builder itself.
  it("makes a sub-agent under itself", async () => {
    expect(await answer(builder, "agents:manage", on("builder"))).toBe(
      "allowed",
    );
  });

  // TEST_SCENARIO: each thing no Agent may do, as one row: who asks, what for, and the refusal. Renaming or deleting is refused wherever the caller holds no role on what holds the Agent, which is every case but its own sub-agent. An Agent that names itself is told so in plain words, since it sees itself; one that names an Agent it holds no role on is told there is none.
  it.each([
    ["tester deletes itself", tester, renameOrDelete("tester"), "FORBIDDEN"],
    [
      "tester deletes its parent",
      tester,
      renameOrDelete("builder"),
      "NOT_FOUND",
    ],
    [
      "tester deletes a sibling",
      tester,
      renameOrDelete("checker"),
      "NOT_FOUND",
    ],
    ["builder deletes itself", builder, renameOrDelete("builder"), "FORBIDDEN"],
    [
      "builder deletes another Agent",
      builder,
      renameOrDelete("scratch"),
      "NOT_FOUND",
    ],
    [
      "builder deletes another Agent's sub-agent",
      builder,
      renameOrDelete("probe"),
      "NOT_FOUND",
    ],
    [
      "builder deletes an Agent that is not there",
      builder,
      renameOrDelete("gone"),
      "NOT_FOUND",
    ],
    [
      "tester makes a sub-agent under its parent",
      tester,
      on("builder"),
      "NOT_FOUND",
    ],
    [
      "builder makes a sub-agent under another Agent",
      builder,
      on("scratch"),
      "NOT_FOUND",
    ],
    [
      "builder makes a sub-agent under its sub-agent",
      builder,
      on("tester"),
      "FORBIDDEN",
    ],
  ] as const)("refuses when %s", async (_what, caller, target, refusal) => {
    expect(await answer(caller, "agents:manage", target)).toBe(refusal);
  });

  // TEST_SCENARIO: a stored row names Ada's builder as the parent of an Agent in Kim's account. The row gives builder nothing: it does not see that Agent, cannot delete it, and a call across Agents leaves it out.
  it("gains nothing from a row that names it parent of another account's Agent", async () => {
    expect(await answer(builder, "agents:read", on("kims-sub"))).toBe(
      "NOT_FOUND",
    );
    expect(
      await answer(builder, "agents:manage", renameOrDelete("kims-sub")),
    ).toBe("NOT_FOUND");
    const across = await decide(
      builder,
      "agents:read",
      { on: "agents" },
      query,
    );
    expect(across.agents).not.toContain("kims-sub");
    /* UNIT_BOUNDARY_DESCRIPTION: and the Agent in Kim's account is still Kim's to delete: the wrong row took nothing from her. */
    expect(
      await answer(
        signedIn("kim"),
        "agents:manage",
        renameOrDelete("kims-sub"),
      ),
    ).toBe("allowed");
  });
});

describe("what a parent drives in its sub-agent", () => {
  const drives = [
    "sessions:manage",
    "files:manage",
    "terminal:manage",
    "lifecycle:manage",
  ] as const;

  // TEST_SCENARIO: builder gives tester prompts, reads and writes its files, enters it, and starts, stops and restarts it.
  it("is its sessions, files, machine and lifecycle", async () => {
    for (const p of drives)
      expect(await answer(builder, p, on("tester")), p).toBe("allowed");
  });

  // TEST_SCENARIO: disabling and enabling are a person's: builder sees tester, so it is told no, never not found; the owner and an editor of builder may.
  it("is never disabling or enabling it", async () => {
    expect(await answer(builder, "availability:manage", on("tester"))).toBe(
      "FORBIDDEN",
    );
    expect(await answer(ada, "availability:manage", on("tester"))).toBe(
      "allowed",
    );
    expect(await answer(ben, "availability:manage", on("tester"))).toBe(
      "allowed",
    );
  });

  // TEST_SCENARIO: a sub-agent drives nothing in its parent or its sibling, and a parent nothing in another Agent's sub-agent.
  it("reaches no parent, sibling or other Agent's sub-agent", async () => {
    const sibling = platformKey("checker");
    for (const p of drives) {
      expect(await answer(tester, p, on("builder")), p).not.toBe("allowed");
      expect(await answer(sibling, p, on("tester")), p).not.toBe("allowed");
      expect(await answer(builder, p, on("probe")), p).not.toBe("allowed");
    }
  });

  // TEST_SCENARIO: an Agent never gives itself prompts or enters its own machine, as a parent does its sub-agent, so it never answers its own approvals. A parent and a sub-agent alike are told no, since each sees itself; a key whose list on itself names both is refused too, because the role on itself does not include them.
  it("is never the Agent itself", async () => {
    const naming = agentKeyCaller(
      "builder",
      ["sessions:manage", "terminal:manage"],
      {
        subAgents: PLATFORM_AGENT_KEY_SCOPES.subAgents,
        ownerSub: "ada",
      },
    );
    for (const p of ["sessions:manage", "terminal:manage"] as const) {
      expect(await answer(builder, p, on("builder")), p).toBe("FORBIDDEN");
      expect(await answer(tester, p, on("tester")), p).toBe("FORBIDDEN");
      expect(await answer(naming, p, on("builder")), p).toBe("FORBIDDEN");
    }
  });
});

describe("what a call across Agents reaches for an Agent", () => {
  // TEST_SCENARIO: builder lists Agents. It reaches itself and its two sub-agents, and no other Agent of Ada's.
  it("reaches itself and its own sub-agents", async () => {
    const across = await decide(
      builder,
      "agents:read",
      { on: "agents" },
      query,
    );
    expect(across.agents).toEqual(["builder", "tester", "checker"]);
  });

  // TEST_SCENARIO: a sub-agent lists Agents. It reaches itself only: not its parent, not its sibling.
  it("reaches only itself for a sub-agent", async () => {
    const across = await decide(tester, "agents:read", { on: "agents" }, query);
    expect(across.agents).toEqual(["tester"]);
  });

  // TEST_SCENARIO: builder asks across Agents for something the role on a sub-agent does not include. The call is still answered, for builder alone: making a sub-agent never takes a call away from its parent, and never widens one to the sub-agent.
  it("leaves out a sub-agent the role there does not allow the permission on", async () => {
    expect(ROLES.parentAgent).not.toContain("platform:read");
    const across = await decide(
      builder,
      "platform:read",
      { on: "agents" },
      query,
    );
    expect(across.agents).toEqual(["builder"]);
  });
});

describe("what people may do with sub-agents", () => {
  // TEST_SCENARIO: Ada, the owner, deletes a sub-agent and its parent alike.
  it("lets the owner rename and delete a sub-agent and its parent", async () => {
    for (const agentId of ["tester", "builder"])
      expect(await answer(ada, "agents:manage", renameOrDelete(agentId))).toBe(
        "allowed",
      );
  });

  // TEST_SCENARIO: Ben edits builder. He sees tester, makes a sub-agent under builder and deletes tester, as he does builder's other work. He cannot rename or delete builder itself, control tester's machine, or touch a sub-agent of an Agent he does not edit.
  it("lets an editor of the parent work with its sub-agents, and no further", async () => {
    expect(await answer(ben, "agents:read", on("tester"))).toBe("allowed");
    expect(await answer(ben, "agents:manage", on("builder"))).toBe("allowed");
    await expect(
      decide(ben, "agents:manage", renameOrDelete("tester"), mutation),
    ).resolves.toMatchObject({
      account: accountOfUser("ada"),
      agents: ["builder", "tester"],
    });
    expect(await answer(ben, "agents:manage", renameOrDelete("builder"))).toBe(
      "FORBIDDEN",
    );
    expect(await answer(ben, "terminal:manage", on("tester"))).toBe(
      "FORBIDDEN",
    );
    expect(await answer(ben, "agents:read", on("probe"))).toBe("NOT_FOUND");
  });

  // TEST_SCENARIO: Kim, who owns another account, asks to delete Ada's sub-agent and is told there is none.
  it("shows another account's sub-agent to nobody", async () => {
    expect(
      await answer(signedIn("kim"), "agents:manage", renameOrDelete("tester")),
    ).toBe("NOT_FOUND");
  });
});

describe("what a key narrower than its role may do", () => {
  // TEST_SCENARIO: a key for builder that names only reading, and a key of Ada's that names only reading, each ask to delete tester. The role would allow it; the key does not name it, so both are refused.
  it("refuses a delete the key does not name", async () => {
    const readOnly = agentKeyCaller("builder", ["agents:read"], {
      subAgents: ["agents:read"],
      ownerSub: "ada",
    });
    expect(
      await answer(readOnly, "agents:manage", renameOrDelete("tester")),
    ).toBe("FORBIDDEN");
    expect(
      await answer(
        userKeyCaller(["agents:read"], "ada"),
        "agents:manage",
        renameOrDelete("tester"),
      ),
    ).toBe("FORBIDDEN");
  });
});
