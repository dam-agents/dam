// TEST_OVERVIEW: who may call each procedure of the API, for every set of scopes a key can carry, bound to every agent or to one, and for a signed-in person. Each gate is written here as the rule of scopes and one agent binding that API keys were first given, and a procedure's gate is the one that admits exactly the principals the procedure admits. A procedure that acts on one agent also names the action it needs there, which is read from its declaration. A file names both for each procedure, so a change to who may call what shows as a changed line. A key that belongs to an agent is answered by the actions it holds and never by its scopes: it is let through by the procedures that name an action it holds, and by no other.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  ACTIONS_ON_AGENT,
  AGENT_KEY_ACTIONS,
  type ActionOnAgent,
  type AgentKeyActions,
  type ApiContext,
} from "api-server-api";
import { appRouter } from "api-server-api/router";
import { markTermsProven } from "api-server-api/trpc";
import { TRPCError } from "@trpc/server";
import { describe, expect, it } from "vitest";

type User = ApiContext["user"];
type Scope = User["scopes"][number];

const SCOPES: readonly Scope[] = [
  "agents:read",
  "agents:operate",
  "agents:manage",
  "credentials:read",
  "credentials:manage",
  "satellites:serve",
];

const SCOPE_SETS: Scope[][] = Array.from(
  { length: 2 ** SCOPES.length },
  (_, mask) => SCOPES.filter((_, bit) => (mask & (1 << bit)) !== 0),
);

const KEYS: User[] = (["*", ["agent-a"]] as const).flatMap((agentIds) =>
  SCOPE_SETS.map((scopes) => ({
    sub: "owner-1",
    preferredUsername: "owner-1",
    scopes,
    agentIds,
    keyId: "key-1",
  })),
);

const PERSON: User = {
  sub: "owner-1",
  preferredUsername: "owner-1",
  scopes: SCOPES,
  agentIds: "*",
};

const PRINCIPALS: User[] = [...KEYS, PERSON, { ...PERSON, isOperator: true }];

const any = (user: User, ...scopes: Scope[]) =>
  scopes.some((s) => user.scopes.includes(s));
const everyAgent = (user: User) => user.agentIds === "*";
const person = (user: User) => user.keyId === undefined;

const GATES: Record<string, (user: User) => boolean> = {
  "agents: read": (u) =>
    any(u, "agents:read", "agents:operate", "agents:manage"),
  "agents: read, every agent": (u) =>
    any(u, "agents:read", "agents:operate", "agents:manage") && everyAgent(u),
  "agents: operate": (u) => any(u, "agents:operate"),
  "agents: operate, every agent": (u) =>
    any(u, "agents:operate") && everyAgent(u),
  "agents: manage, every agent": (u) =>
    any(u, "agents:manage") && everyAgent(u),
  "credentials: read": (u) => any(u, "credentials:read", "credentials:manage"),
  "credentials: read, every agent": (u) =>
    any(u, "credentials:read", "credentials:manage") && everyAgent(u),
  "credentials: manage": (u) => any(u, "credentials:manage"),
  "satellites: serve, every agent": (u) =>
    any(u, "satellites:serve") && everyAgent(u),
  "a signed-in person": person,
  "a platform operator": (u) => u.isOperator === true,
  anyone: () => true,
};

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

async function gateOf(path: string): Promise<string> {
  const row = await Promise.all(PRINCIPALS.map((user) => admits(path, user)));
  const gate = Object.entries(GATES).find(([, rule]) =>
    PRINCIPALS.every((user, i) => rule(user) === row[i]),
  );
  if (gate) return gate[0];
  return `no known gate: ${row.map((ok) => (ok ? "1" : "0")).join("")}`;
}

const PROCEDURES = appRouter._def.procedures as unknown as Record<
  string,
  {
    _def: {
      meta?: { needs?: ActionOnAgent; everyAgent?: true; across?: true };
    };
  }
>;

function actionOf(path: string): string {
  const meta = PROCEDURES[path]!._def.meta;
  if (meta?.needs === undefined) return "";
  return `; ${meta.needs} ${meta.across ? "across agents" : "on one agent"}`;
}

const agentKey = (agentActions: AgentKeyActions): User => ({
  sub: "owner-1",
  preferredUsername: "owner-1",
  scopes: SCOPES,
  agentIds: ["agent-a"],
  keyId: "key-agent-a",
  actingAgent: "agent-a",
  agentActions,
});

async function letThrough(user: User): Promise<string[]> {
  const paths = Object.keys(PROCEDURES).sort();
  const row = await Promise.all(paths.map((path) => admits(path, user)));
  return paths.filter((_, i) => row[i]);
}

const RECORD = fileURLToPath(
  new URL("./procedure-access.json", import.meta.url),
);

describe("the gate of every procedure", () => {
  // TEST_SCENARIO: every procedure is called as every principal with no input, which the gate answers before the input is read, and with services that all throw, so a procedure that is let through stops at its first step. Each one admits exactly the principals of one known gate, and that gate, with the action the procedure declares, is what the record names for it.
  it("is the one the record names", async () => {
    const paths = Object.keys(appRouter._def.procedures).sort();
    const found: Record<string, string> = {};
    for (const path of paths)
      found[path] = `${await gateOf(path)}${actionOf(path)}`;
    if (process.env.RECORD_PROCEDURE_ACCESS === "1")
      writeFileSync(RECORD, `${JSON.stringify(found, null, 2)}\n`);
    expect(found).toEqual(JSON.parse(readFileSync(RECORD, "utf8")));
  });
});

describe("a key that belongs to an agent", () => {
  // TEST_SCENARIO: the key carries every scope a key can, and holds every action on its own Agent. Its scopes open nothing: it is let through by exactly the procedures that name an action, and by none that reads across the owner's Agents. The label a procedure carries for the record is therefore what the procedure enforces.
  it("is let through by the procedures that name an action, and by no other", async () => {
    const everyAction = Object.keys(ACTIONS_ON_AGENT) as ActionOnAgent[];
    const named = Object.keys(PROCEDURES)
      .sort()
      .filter((path) => {
        const meta = PROCEDURES[path]!._def.meta;
        return meta?.needs !== undefined && meta.everyAgent !== true;
      });
    expect(named.length).toBeGreaterThan(100);
    expect(
      await letThrough(agentKey({ itself: everyAction, subAgents: [] })),
    ).toEqual(named);
    expect(
      await letThrough(agentKey({ itself: [], subAgents: everyAction })),
    ).toEqual(named);
  });

  // TEST_SCENARIO: with the two lists every Agent's key holds today, the key is let through by the read of one Agent, the list of Agents and the procedures of an Agent's schedules, and by nothing else on the whole API. A key that holds no action is let through by nothing.
  it("is let through today by the reads of its agent and the procedures of its schedules alone", async () => {
    expect(await letThrough(agentKey(AGENT_KEY_ACTIONS))).toEqual([
      "agents.get",
      "agents.list",
      "schedules.clearSessionChoices",
      "schedules.createCron",
      "schedules.createOnce",
      "schedules.createRRule",
      "schedules.delete",
      "schedules.get",
      "schedules.list",
      "schedules.resetSession",
      "schedules.runNow",
      "schedules.toggle",
      "schedules.updateCron",
      "schedules.updateOnce",
      "schedules.updateRRule",
    ]);
    expect(await letThrough(agentKey({ itself: [], subAgents: [] }))).toEqual(
      [],
    );
  });
});
