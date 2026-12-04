// TEST_OVERVIEW: who may call each procedure of the API. Every procedure is called with no input, and with one that names an Agent, as every kind of caller: a person signed in, an operator signed in, an owner key holding no scope or one scope of the table, and an Agent key holding one scope on its own Agent or on its sub-agents. The one scope that lets an owner key through, and whether an Agent key holding it is let through too, and on which of its lists, is what a committed file names for each procedure, so a change to who may call what shows as a changed line. The same calls hold the table to what the procedures ask: every scope is asked for somewhere, a scope kept for a person or an operator is asked only by procedures no key passes, and the scopes an Agent key may hold are exactly those of the procedures it passes. For an Agent key they also hold that the table's row decides and not the key's lists, that a scope which only reads changes nothing, and that every change such a key can make is one this file names.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { ApiContext } from "api-server-api";
import { appRouter } from "api-server-api/router";
import {
  AGENT_KEY_SCOPES,
  agentKeyWord,
  KEY_SCOPES,
  SCOPE_NAMES,
  SCOPES,
  type Scope,
} from "api-server-api/scopes";
import { actsOnAgent } from "api-server-api/auth-procedures";
import { markTermsProven, t } from "api-server-api/trpc";
import { TRPCError } from "@trpc/server";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { AGENT_OWN_KEY_SCOPES } from "../../modules/api-keys/index.js";

type User = ApiContext["user"];

const PERSON: User = {
  sub: "owner-1",
  preferredUsername: "owner-1",
  holder: { kind: "person" },
  agentIds: "*",
};
const OPERATOR: User = { ...PERSON, isOperator: true };

const ownerKey = (scopes: readonly Scope[]): User => ({
  sub: "owner-1",
  preferredUsername: "owner-1",
  holder: { kind: "ownerKey", scopes },
  agentIds: "*",
  keyId: "key-1",
});

const agentKey = (
  itself: readonly Scope[],
  subAgents: readonly Scope[] = [],
): User => ({
  sub: "owner-1",
  preferredUsername: "owner-1",
  holder: { kind: "agentKey", agentId: "agent-a", itself, subAgents },
  agentIds: ["agent-a"],
  keyId: "key-agent-a",
});

const reached = new Error("the procedure was let through");

function contextOf(user: User): ApiContext {
  const service: unknown = new Proxy(() => undefined, {
    get: () => service,
    apply: () => {
      throw reached;
    },
  });
  const ctx = new Proxy({} as Record<string, unknown>, {
    get: (_, key) => {
      if (key === "user") return user;
      if (key === "actOnAgent") return async () => ({ ok: true, ctx });
      if (key === "acrossAgents") return async () => ctx;
      return service;
    },
  }) as unknown as ApiContext;
  markTermsProven(ctx);
  return ctx;
}

async function passes(call: () => Promise<unknown>): Promise<boolean> {
  try {
    await call();
    return true;
  } catch (e) {
    return !(e instanceof TRPCError && e.code === "FORBIDDEN");
  }
}

/* UNIT_BOUNDARY_DESCRIPTION: whether a procedure lets a caller through. It is called with no input, and with an input that names the one Agent of the test's Agent key: a procedure whose input may leave the Agent out refuses an Agent key when it does, and answers it when it names the key's own Agent. */
async function admits(path: string, user: User): Promise<boolean> {
  const call = path
    .split(".")
    .reduce<unknown>(
      (at, key) => (at as Record<string, unknown>)[key],
      appRouter.createCaller(contextOf(user)),
    ) as (input?: unknown) => Promise<unknown>;
  return (
    (await passes(() => call(undefined))) ||
    passes(() => call({ agentId: "agent-a" }))
  );
}

const PROCEDURES = appRouter._def.procedures as unknown as Record<
  string,
  {
    _def: {
      type: "query" | "mutation" | "subscription";
      meta?: { needs?: Scope; on?: "agent" | "across" | "account" };
    };
  }
>;
const PATHS = Object.keys(PROCEDURES).sort();

const WHERE = {
  agent: "on one agent",
  across: "across agents",
  account: "on the account",
} as const;

/* UNIT_BOUNDARY_DESCRIPTION: what a procedure lets through, in words: a credential of any kind; one scope, held by an owner key, and where it applies, and whether an Agent key holding that scope passes too, on its own Agent, on its sub-agents or on both; or a person or an operator signed in, when no key passes at all. */
async function ruleOf(path: string): Promise<string> {
  if (await admits(path, ownerKey([]))) return "any credential";
  const passing: Scope[] = [];
  for (const s of KEY_SCOPES)
    if (await admits(path, ownerKey([s]))) passing.push(s);
  const meta = PROCEDURES[path]!._def.meta;
  if (passing.length === 0) {
    const label = meta?.needs ?? "?";
    if (await admits(path, PERSON)) return `${label}, a signed-in person`;
    if (await admits(path, OPERATOR)) return `${label}, a platform operator`;
    return "nobody";
  }
  const scope = passing.find((s) => s.endsWith(":read")) ?? passing[0]!;
  const rule = `${scope}, ${WHERE[meta?.on ?? "account"]}`;
  const onItself = await admits(path, agentKey([scope]));
  const onSubAgents = await admits(path, agentKey([], [scope]));
  if (onItself && onSubAgents) return `${rule}, an agent key too`;
  if (onItself) return `${rule}, an agent key on its own agent`;
  if (onSubAgents) return `${rule}, an agent key on its sub-agents`;
  return rule;
}

async function letThrough(user: User): Promise<string[]> {
  const row = await Promise.all(PATHS.map((path) => admits(path, user)));
  return PATHS.filter((_, i) => row[i]);
}

const RECORD = fileURLToPath(
  new URL("./procedure-access.json", import.meta.url),
);

describe("who may call every procedure", () => {
  // TEST_SCENARIO: every procedure is called as every kind of caller with no input, which the checks answer before the input is read, and with services that all throw, so a procedure that is let through stops at its first step. What lets each one through is what the record names for it.
  it("is what the record names", async () => {
    const found: Record<string, string> = {};
    for (const path of PATHS) found[path] = await ruleOf(path);
    if (process.env.RECORD_PROCEDURE_ACCESS === "1")
      writeFileSync(RECORD, `${JSON.stringify(found, null, 2)}\n`);
    expect(found).toEqual(JSON.parse(readFileSync(RECORD, "utf8")));
  });

  // TEST_SCENARIO: the scope a procedure names for a reader is the scope that lets an owner key through, so the label is what the procedure enforces.
  it("names the scope it asks for", async () => {
    for (const path of PATHS) {
      const needs = PROCEDURES[path]!._def.meta?.needs;
      if (needs === undefined) continue;
      if (SCOPES[needs].heldBy !== "anyone") continue;
      expect(await admits(path, ownerKey([needs])), path).toBe(true);
      expect(await admits(path, ownerKey([])), path).toBe(false);
    }
  });
});

describe("the one table of scopes", () => {
  // TEST_SCENARIO: every scope of the table is asked for somewhere: by a procedure, or by the sockets that open a session or a terminal on an Agent. A scope nothing asks for is a scope nobody needs.
  it("has no scope that nothing asks for", () => {
    const used = new Set<string>([
      ...PATHS.map((p) => PROCEDURES[p]!._def.meta?.needs).filter(
        (s): s is Scope => s !== undefined,
      ),
      "sessions:manage",
      "terminal:manage",
    ]);
    expect(SCOPE_NAMES.filter((s) => !used.has(s))).toEqual([]);
  });

  // TEST_SCENARIO: a procedure that asks for a scope kept for the signed-in owner, or for an operator, lets no key through, whatever the key holds.
  it("keeps to a person and to an operator what only they may do", async () => {
    const everything = ownerKey(KEY_SCOPES);
    const agentEverything = agentKey(
      AGENT_KEY_SCOPES.itself,
      AGENT_KEY_SCOPES.subAgents,
    );
    for (const path of PATHS) {
      const needs = PROCEDURES[path]!._def.meta?.needs;
      if (needs === undefined || SCOPES[needs].heldBy === "anyone") continue;
      expect(await admits(path, everything), path).toBe(false);
      expect(await admits(path, agentEverything), path).toBe(false);
    }
  });
});

describe("an agent key", () => {
  /* UNIT_BOUNDARY_DESCRIPTION: the procedures that apply on one Agent or across Agents and ask for a scope whose row opens it to the given list of an Agent key. */
  const openTo = (list: "itself" | "subAgents") =>
    PATHS.filter((path) => {
      const meta = PROCEDURES[path]!._def.meta;
      return (
        (meta?.on === "agent" || meta?.on === "across") &&
        agentKeyWord(meta.needs!, list) !== "never"
      );
    });
  const onAgents = [
    ...new Set([...openTo("itself"), ...openTo("subAgents")]),
  ].sort();

  // TEST_SCENARIO: holding every scope an Agent key may hold on its own Agent, it is let through by exactly the procedures that apply on one Agent or across Agents and ask for a scope whose row opens it on the key's own Agent; holding every scope it may hold on sub-agents, by exactly those whose row opens it on sub-agents. Neither passes a procedure on the account. Every scope a list may hold is asked for by one of its procedures.
  it("is let through, for each of its lists, by the procedures the table opens to that list, and by no other", async () => {
    expect(onAgents.length).toBeGreaterThan(80);
    for (const [list, user] of [
      ["itself", agentKey(AGENT_KEY_SCOPES.itself)],
      ["subAgents", agentKey([], AGENT_KEY_SCOPES.subAgents)],
    ] as const) {
      const open = openTo(list);
      expect(await letThrough(user), list).toEqual(open);
      const asked = new Set(open.map((p) => PROCEDURES[p]!._def.meta!.needs!));
      expect([...AGENT_KEY_SCOPES[list]].sort(), list).toEqual(
        [...asked].sort(),
      );
    }
  });

  // TEST_SCENARIO: an Agent key never deletes its own Agent, whatever its list for its own Agent names; it may delete a sub-agent of its Agent when its list for sub-agents holds the scope.
  it("deletes a sub-agent and never its own agent", async () => {
    expect(await admits("agents.delete", agentKey(SCOPE_NAMES))).toBe(false);
    expect(await admits("agents.delete", agentKey([], ["agent:delete"]))).toBe(
      true,
    );
  });

  // TEST_SCENARIO: a key whose stored lists name every scope a key can hold, as a key stored before the rule or a changed row would, is let through by the same procedures and no more: the table's row answers, not what the key's lists say.
  it("gains nothing from a list that names a scope no agent key may hold", async () => {
    expect(await letThrough(agentKey(KEY_SCOPES, KEY_SCOPES))).toEqual(
      onAgents,
    );
    expect(await letThrough(agentKey(SCOPE_NAMES, SCOPE_NAMES))).toEqual(
      onAgents,
    );
  });

  // TEST_SCENARIO: every procedure that a scope which only reads opens to an Agent key is a query. A procedure that would change something under such a scope refuses an Agent key and still answers an owner key.
  it("only reads with a scope that only reads", async () => {
    for (const path of onAgents) {
      const { type, meta } = PROCEDURES[path]!._def;
      const words = [
        agentKeyWord(meta!.needs!, "itself"),
        agentKeyWord(meta!.needs!, "subAgents"),
      ];
      if (!words.includes("changes")) expect(type, path).toBe("query");
    }
    const changing = t.router({
      change: actsOnAgent({
        needs: "agent:read",
        input: z.undefined(),
        target: () => null,
      }).mutation(() => "changed"),
    });
    const call = (user: User) =>
      passes(() => changing.createCaller(contextOf(user)).change());
    expect(await call(ownerKey(["agent:read"]))).toBe(true);
    expect(await call(agentKey(["agent:read"]))).toBe(false);
  });

  // TEST_SCENARIO: a procedure on one Agent whose input names no Agent reads or changes something of the owner's account, as reading the owner's profiles or setting the owner's own spend limit does. Read or change, it refuses an Agent key that holds the scope, and still answers an owner key.
  it("is refused a call that names no agent", async () => {
    const onNoAgent = t.router({
      read: actsOnAgent({
        needs: "schedules:read",
        input: z.undefined(),
        target: () => null,
      }).query(() => "read"),
      change: actsOnAgent({
        needs: "schedules:manage",
        input: z.undefined(),
        target: () => null,
      }).mutation(() => "changed"),
    });
    const as = (user: User) => onNoAgent.createCaller(contextOf(user));
    const owner = ownerKey(["schedules:manage"]);
    expect(await passes(() => as(owner).read())).toBe(true);
    expect(await passes(() => as(owner).change())).toBe(true);
    for (const key of [
      agentKey(["schedules:manage"]),
      agentKey([], ["schedules:manage"]),
    ]) {
      expect(await passes(() => as(key).read())).toBe(false);
      expect(await passes(() => as(key).change())).toBe(false);
    }
  });

  // TEST_SCENARIO: these are all the changes a call made with an Agent key can make, whatever the key holds. Each deletes a sub-agent, makes an Agent work on a schedule, makes, changes, shares or deletes its own Agent's artifacts, installs and removes its own Agent's skills, or keeps its own Agent's Environments awake, changes when they expire and deletes them, as the Agent's own artifact, skill and Environment tools do: none gives any Agent something to reach. A new procedure that changes something and lets an Agent key through fails here until it is named.
  it("changes only what this list names", async () => {
    const all = await letThrough(agentKey(SCOPE_NAMES, SCOPE_NAMES));
    expect(
      all.filter((path) => PROCEDURES[path]!._def.type !== "query"),
    ).toEqual([
      "agents.delete",
      "artifactLibrary.create",
      "artifactLibrary.delete",
      "artifactLibrary.setSharing",
      "artifactLibrary.update",
      "environments.delete",
      "environments.extend",
      "environments.setAwake",
      "schedules.clearSessionChoices",
      "schedules.createCron",
      "schedules.createOnce",
      "schedules.createRRule",
      "schedules.delete",
      "schedules.resetSession",
      "schedules.runNow",
      "schedules.toggle",
      "schedules.updateCron",
      "schedules.updateOnce",
      "schedules.updateRRule",
      "skills.applyBatch",
      "skills.createLocal",
      "skills.deleteLocal",
      "skills.install",
      "skills.sets.applyToAgent",
      "skills.sources.setHidden",
      "skills.uninstall",
    ]);
  });

  // TEST_SCENARIO: with the two lists the platform gives every Agent's own key, the key is let through by the read of one Agent, the list of Agents and the procedures of an Agent's schedules, and by nothing else on the whole API. A key that holds nothing is let through by nothing.
  it("is let through, as an agent's own key, by the reads of its agent and the procedures of its schedules alone", async () => {
    expect(
      await letThrough(
        agentKey(AGENT_OWN_KEY_SCOPES.itself, AGENT_OWN_KEY_SCOPES.subAgents),
      ),
    ).toEqual([
      "agents.get",
      "agents.list",
      "agents.runtimeFleet",
      "schedules.clearSessionChoices",
      "schedules.createCron",
      "schedules.createOnce",
      "schedules.createRRule",
      "schedules.delete",
      "schedules.get",
      "schedules.list",
      "schedules.listForOwner",
      "schedules.resetSession",
      "schedules.runNow",
      "schedules.toggle",
      "schedules.updateCron",
      "schedules.updateOnce",
      "schedules.updateRRule",
    ]);
    expect(await letThrough(agentKey([]))).toEqual([]);
  });
});
