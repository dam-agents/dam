// TEST_OVERVIEW: who may call each procedure of the API. Every procedure is called with no input as every kind of caller: a person signed in, an operator signed in, an owner key holding no scope or one scope of the table, and an Agent key holding one scope on its own Agent. The one scope that lets an owner key through, and whether an Agent key holding it is let through too, is what a committed file names for each procedure, so a change to who may call what shows as a changed line. The same calls hold the table to what the procedures ask: every scope is asked for somewhere, a scope kept for a person or an operator is asked only by procedures no key passes, and the scopes an Agent key may hold are exactly those of the procedures it passes.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { ApiContext } from "api-server-api";
import { appRouter } from "api-server-api/router";
import {
  AGENT_KEY_SCOPES,
  KEY_SCOPES,
  SCOPE_NAMES,
  SCOPES,
  type Scope,
} from "api-server-api/scopes";
import { markTermsProven } from "api-server-api/trpc";
import { TRPCError } from "@trpc/server";
import { describe, expect, it } from "vitest";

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

async function admits(path: string, user: User): Promise<boolean> {
  const call = path
    .split(".")
    .reduce<unknown>(
      (at, key) => (at as Record<string, unknown>)[key],
      appRouter.createCaller(contextOf(user)),
    ) as (input?: unknown) => Promise<unknown>;
  try {
    await call(undefined);
    return true;
  } catch (e) {
    return !(e instanceof TRPCError && e.code === "FORBIDDEN");
  }
}

const PROCEDURES = appRouter._def.procedures as unknown as Record<
  string,
  { _def: { meta?: { needs?: Scope; on?: "agent" | "across" | "account" } } }
>;
const PATHS = Object.keys(PROCEDURES).sort();

const WHERE = {
  agent: "on one agent",
  across: "across agents",
  account: "on the account",
} as const;

/* UNIT_BOUNDARY_DESCRIPTION: what a procedure lets through, in words: a credential of any kind; one scope, held by an owner key, and where it applies; or a person or an operator signed in, when no key passes at all. */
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
  return `${scope}, ${WHERE[meta?.on ?? "account"]}`;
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
    const agentEverything = agentKey(AGENT_KEY_SCOPES, AGENT_KEY_SCOPES);
    for (const path of PATHS) {
      const needs = PROCEDURES[path]!._def.meta?.needs;
      if (needs === undefined || SCOPES[needs].heldBy === "anyone") continue;
      expect(await admits(path, everything), path).toBe(false);
      expect(await admits(path, agentEverything), path).toBe(false);
    }
  });
});

describe("an agent key", () => {
  // TEST_SCENARIO: holding every scope an Agent key may hold, on itself or on its sub-agents, it is let through by exactly the procedures that apply on one Agent or across Agents with a scope a key may hold, and by none on the account. The scopes it may hold are exactly the ones those procedures ask for, and the sockets of a session and a terminal.
  it("is let through by the procedures on an agent, and by no other", async () => {
    const onAgents = PATHS.filter((path) => {
      const meta = PROCEDURES[path]!._def.meta;
      return (
        (meta?.on === "agent" || meta?.on === "across") &&
        SCOPES[meta.needs!].heldBy === "anyone"
      );
    });
    expect(onAgents.length).toBeGreaterThan(100);
    expect(await letThrough(agentKey(AGENT_KEY_SCOPES))).toEqual(onAgents);
    expect(await letThrough(agentKey([], AGENT_KEY_SCOPES))).toEqual(onAgents);
    const asked = new Set(
      onAgents.map((p) => PROCEDURES[p]!._def.meta!.needs!),
    );
    asked.add("sessions:manage").add("terminal:manage");
    expect([...AGENT_KEY_SCOPES].sort()).toEqual([...asked].sort());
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
