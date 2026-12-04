// TEST_OVERVIEW: who may call each procedure of the API, for every set of scopes a key can carry, bound to every agent or to one, for the same keys when they belong to an agent, and for a signed-in person. Every procedure declares its rule: its gate and whether it acts on one agent. Each gate is written here as the rule of scopes and one agent binding that API keys were first given, and the gate a procedure declares is the one that admits exactly the principals the procedure admits. A file names the rule of each procedure, so a change to who may call what shows as a changed line. A key that states access entries, with a reach of its own for one action, is admitted by exactly the gates whose area and action its entries cover.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  gateLabel,
  narrowestReach,
  ruleLabel,
  type AccessEntry,
  type ApiContext,
  type ProcedureRule,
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

/* UNIT_BOUNDARY_DESCRIPTION: keys that belong to an Agent, with the same scopes and binding as a key of its owner's: only the gate of an act in the owner's own name tells the two apart. */
const AGENT_KEYS: User[] = KEYS.filter((key) => key.agentIds !== "*").map(
  (key) => ({ ...key, keyId: "key-agent", actingAgent: "agent-a" }),
);

const PRINCIPALS: User[] = [
  ...KEYS,
  ...AGENT_KEYS,
  PERSON,
  { ...PERSON, isOperator: true },
];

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
  "agents: manage": (u) => any(u, "agents:manage"),
  "agents: manage, every agent": (u) =>
    any(u, "agents:manage") && everyAgent(u),
  "credentials: read": (u) => any(u, "credentials:read", "credentials:manage"),
  "credentials: read, every agent": (u) =>
    any(u, "credentials:read", "credentials:manage") && everyAgent(u),
  "credentials: manage": (u) => any(u, "credentials:manage"),
  "satellites: serve, every agent": (u) =>
    any(u, "satellites:serve") && everyAgent(u),
  "a signed-in person": person,
  "the owner, not an agent's key": (u) => u.actingAgent === undefined,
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
      if (key === "withReach")
        return (agentIds: User["agentIds"]) => contextOf({ ...user, agentIds });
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

const entryOf = (scope: Scope, reach: AccessEntry["reach"]): AccessEntry => {
  const [area, action] = scope.split(":") as [
    AccessEntry["area"],
    AccessEntry["action"],
  ];
  return { area, action, reach };
};

const AREAS: Scope[][] = [
  ["agents:read", "agents:operate", "agents:manage"],
  ["credentials:read", "credentials:manage"],
  ["satellites:serve"],
];

const oneNarrowed = (scopes: Scope[]): AccessEntry[][] =>
  scopes.map((narrow) =>
    scopes.map((scope) =>
      entryOf(scope, scope === narrow ? ["agent-a"] : "all"),
    ),
  );

const MIXED_KEYS: AccessEntry[][] = [
  ...oneNarrowed([...SCOPES]),
  ...AREAS.flatMap((area) =>
    SCOPE_SETS.filter(
      (scopes) =>
        scopes.length > 0 && scopes.every((scope) => area.includes(scope)),
    ).flatMap(oneNarrowed),
  ),
];

const GIVES: Record<string, AccessEntry["action"][]> = {
  read: ["read", "operate", "manage"],
  operate: ["operate"],
  manage: ["manage"],
  serve: ["serve"],
};

function gateAdmits(gate: string, access: AccessEntry[]): boolean {
  if (gate === "anyone" || gate === "the owner, not an agent's key")
    return true;
  const named = /^(\w+): (\w+)(, every agent)?$/.exec(gate);
  if (!named) return false;
  const [, area, action, everyAgent] = named;
  const covering = access.filter(
    (entry) => entry.area === area && GIVES[action!]!.includes(entry.action),
  );
  if (covering.length === 0) return false;
  return !everyAgent || covering.some((entry) => entry.reach === "all");
}

const RECORD = fileURLToPath(
  new URL("./procedure-access.json", import.meta.url),
);

const PROCEDURES = appRouter._def.procedures as unknown as Record<
  string,
  { _def: { meta?: { rule?: ProcedureRule } } }
>;

const ruleOf = (path: string): ProcedureRule | undefined =>
  PROCEDURES[path]!._def.meta?.rule;

describe("the rule of every procedure", () => {
  // TEST_SCENARIO: every procedure of the API is asked for the rule it declares. None is without one, so a procedure built with no named gate fails here.
  it("is declared", () => {
    const without = Object.keys(PROCEDURES).filter((path) => !ruleOf(path));
    expect(without).toEqual([]);
  });

  // TEST_SCENARIO: a procedure that manages Agents without needing every Agent acts on one Agent, so the check before it holds its input to the caller's reach: no procedure manages across the Agents a narrower key reaches.
  it("manages without every agent only on one agent", () => {
    const across = Object.keys(PROCEDURES).filter((path) => {
      const rule = ruleOf(path)!;
      return (
        rule.gate.who === "access" &&
        rule.gate.area === "agents" &&
        rule.gate.action === "manage" &&
        !rule.gate.everyAgent &&
        rule.onAgent === undefined
      );
    });
    expect(across).toEqual([]);
  });

  // TEST_SCENARIO: every procedure is called as every principal with no input, which the gate answers before the input is read, and with services that all throw, so a procedure that is let through stops at its first step. Each one admits exactly the principals of the gate it declares, so no procedure declares one gate and enforces another.
  it("names the gate the procedure enforces", async () => {
    const wrong: string[] = [];
    for (const path of Object.keys(PROCEDURES).sort()) {
      const declared = gateLabel(ruleOf(path)!.gate);
      const enforced = await gateOf(path);
      if (declared !== enforced)
        wrong.push(`${path}: declares "${declared}", enforces "${enforced}"`);
    }
    expect(wrong).toEqual([]);
  }, 60_000);

  // TEST_SCENARIO: the rule of every procedure, its gate and whether it acts on one agent with which Agent Permission for an Agent Editor, is written as one line. The lines are the ones the record holds.
  it("is the one the record names", () => {
    const found: Record<string, string> = {};
    for (const path of Object.keys(PROCEDURES).sort())
      found[path] = ruleLabel(ruleOf(path)!);
    if (process.env.RECORD_PROCEDURE_ACCESS === "1")
      writeFileSync(RECORD, `${JSON.stringify(found, null, 2)}\n`);
    expect(found).toEqual(JSON.parse(readFileSync(RECORD, "utf8")));
  });

  // TEST_SCENARIO: keys that state their entries: all six areas and actions, and every set of them within one area, each time with one of them narrowed to a single agent and the others reaching every agent. Each procedure admits such a key exactly when the entries cover the area and action its declared gate names, with every agent in reach where the gate needs that. So a narrowed action is refused where it must reach every agent, and the wider entries beside it do not widen it.
  it("admits a key by the entries that cover its area and action", async () => {
    const wrong: string[] = [];
    for (const path of Object.keys(PROCEDURES)) {
      const gate = gateLabel(ruleOf(path)!.gate);
      await Promise.all(
        MIXED_KEYS.map(async (access) => {
          const admitted = await admits(path, {
            sub: "owner-1",
            preferredUsername: "owner-1",
            scopes: [],
            agentIds: narrowestReach(access),
            access,
            keyId: "key-1",
          });
          if (admitted !== gateAdmits(gate, access))
            wrong.push(`${path} ${JSON.stringify(access)}`);
        }),
      );
    }
    expect(wrong).toEqual([]);
  }, 60_000);

  // TEST_SCENARIO: keys whose one entry names an Agent Permission on one agent: reading with view, operating with connections, managing with schedules. Every procedure is called as each. A procedure admits such a key only when it acts on one agent, declares that permission, and its gate needs that action without needing every agent. Every other procedure refuses it: across agents the entry gives nothing. The eleven schedule writes are the procedures that manage an agent and admit such a key; every other one needs a key that reaches every agent, or names another permission, as creating a sub-agent and deleting an agent do.
  it("admits a key by an entry that names permissions only where the rule names one of them", async () => {
    const keys: AccessEntry[] = [
      {
        area: "agents",
        action: "read",
        reach: ["agent-a"],
        permissions: ["view"],
      },
      {
        area: "agents",
        action: "operate",
        reach: ["agent-a"],
        permissions: ["connections"],
      },
      {
        area: "agents",
        action: "manage",
        reach: ["agent-a"],
        permissions: ["schedules"],
      },
    ];
    const wrong: string[] = [];
    const admitted: Record<string, number> = {};
    for (const path of Object.keys(PROCEDURES)) {
      const rule = ruleOf(path)!;
      for (const entry of keys) {
        const expected =
          rule.gate.who === "anyone" ||
          rule.gate.who === "owner" ||
          (rule.gate.who === "access" &&
            rule.gate.area === "agents" &&
            rule.gate.action === entry.action &&
            !rule.gate.everyAgent &&
            rule.onAgent !== undefined &&
            rule.onAgent.permission !== null &&
            entry.permissions!.includes(rule.onAgent.permission));
        const got = await admits(path, {
          sub: "owner-1",
          preferredUsername: "owner-1",
          scopes: [],
          agentIds: narrowestReach([entry]),
          access: [entry],
          keyId: "key-1",
        });
        if (got !== expected) wrong.push(`${path} ${entry.action}`);
        if (got && rule.gate.who !== "anyone" && rule.gate.who !== "owner")
          admitted[entry.action] = (admitted[entry.action] ?? 0) + 1;
      }
    }
    expect(wrong).toEqual([]);
    expect(admitted).toEqual({ read: 29, manage: 11, operate: 2 });
  }, 60_000);
});
