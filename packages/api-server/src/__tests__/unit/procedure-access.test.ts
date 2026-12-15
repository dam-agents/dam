// TEST_OVERVIEW: every API call declares the one permission it needs and the resource that permission applies to, and the declarations are printed to a file a reviewer reads line by line; together with the record of the access decision, it says who may call each procedure. A read permission never changes anything.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { isPermission, type ProcedureAccess } from "api-server-api";
import { appRouter } from "api-server-api/router";
import { describe, expect, it } from "vitest";

import { RUNTIME_PERMISSIONS } from "../../apps/api-server/access/runtime-calls.js";

interface Declared {
  type: string;
  access: Partial<ProcedureAccess> | undefined;
}

const procedures = Object.entries(
  appRouter._def.procedures as unknown as Record<
    string,
    { _def: { type: string; meta?: Partial<ProcedureAccess> } }
  >,
).map(([path, procedure]): [string, Declared] => [
  path,
  { type: procedure._def.type, access: procedure._def.meta },
]);

const RECORD = fileURLToPath(
  new URL("./procedure-access.json", import.meta.url),
);

describe("the access every procedure declares", () => {
  // TEST_SCENARIO: no procedure is reachable without a declaration: each names a permission of the table and one of the five resource kinds.
  it("names a permission and a resource for every procedure", () => {
    const undeclared = procedures.filter(
      ([, { access }]) =>
        access?.permission === undefined ||
        !isPermission(access.permission) ||
        !["agent", "holder", "agents", "account", "install"].includes(
          access.on ?? "",
        ),
    );
    expect(undeclared.map(([path]) => path)).toEqual([]);
  });

  // TEST_SCENARIO: an Agent holds `agents:manage` on itself, so every procedure that asks for it is listed here with where it is decided: making an Agent on the account, making a sub-agent on the parent the call names, renaming and deleting an Agent on what holds it. A new procedure that asks for it fails here until a person has read what it lets an Agent do to itself.
  it("asks for agents:manage in four procedures only, none decided on the Agent it changes", () => {
    expect(
      Object.fromEntries(
        procedures
          .filter(([, { access }]) => access?.permission === "agents:manage")
          .map(([path, { access }]) => [path, access?.on]),
      ),
    ).toEqual({
      "agents.create": "account",
      "agents.createSubAgent": "agent",
      "agents.update": "holder",
      "agents.delete": "holder",
    });
  });

  // TEST_SCENARIO: an Agent holds `connections:manage` on its sub-agents, so every procedure that asks for it is listed here. The two that write an Agent's set of Connections go through the one write that holds a grant to what its granting principal holds. The third only picks, among the Connections an Agent already holds, the one it uses first. A new procedure that asks for it fails here until a person has read what it would let an Agent grant.
  it("asks for connections:manage in three procedures only, each decided on the Agent it changes", () => {
    expect(
      Object.fromEntries(
        procedures
          .filter(
            ([, { access }]) => access?.permission === "connections:manage",
          )
          .map(([path, { access }]) => [path, access?.on]),
      ),
    ).toEqual({
      "connections.setAgentConnections": "agent",
      "connections.updateAgentConnections": "agent",
      "connections.setPreferredConnection": "agent",
    });
  });

  // TEST_SCENARIO: an Agent holds `egressRules:manage` on its sub-agents, so every procedure that asks for it is listed here, each with who may call it. Two are an Agent's: copying its rules for one host, and removing an allow rule. Every other one refuses an Agent in its own service; a new procedure fails here until a person reads it and says which it is.
  it("asks for egressRules:manage in eight procedures only, two of them an Agent's", () => {
    const AGENTS = new Set(["egressRules.copy", "egressRules.revoke"]);
    expect(
      Object.fromEntries(
        procedures
          .filter(
            ([, { access }]) => access?.permission === "egressRules:manage",
          )
          .map(([path, { access }]) => [
            path,
            `${access?.on}, ${AGENTS.has(path) ? "an Agent's" : "the owner's"}`,
          ]),
      ),
    ).toEqual({
      "agents.setWebSearchControl": "agent, the owner's",
      "egressRules.applyPreset": "agent, the owner's",
      "egressRules.create": "agent, the owner's",
      "egressRules.copy": "agent, an Agent's",
      "egressRules.restorePlatformRule": "agent, the owner's",
      "egressRules.revoke": "agent, an Agent's",
      "egressRules.update": "agent, the owner's",
      "webSearch.setRule": "agent, the owner's",
    });
  });

  // TEST_SCENARIO: an Agent holds `spendLimits:manage` on its sub-agents, so every procedure that asks for it is listed here. There are two. One is on an Agent: setting, changing and clearing a daily limit, where its service runs the escalation check. The other is a limit for all agents, on the account, where no Agent holds a role. A new procedure fails here until a person reads it and says whether an Agent may call it.
  it("asks for spendLimits:manage in two procedures only", () => {
    expect(
      Object.fromEntries(
        procedures
          .filter(
            ([, { access }]) => access?.permission === "spendLimits:manage",
          )
          .map(([path, { access }]) => [path, access?.on]),
      ),
    ).toEqual({
      "spend.setLimit": "agent",
      "spend.setAccountLimit": "account",
    });
  });

  // TEST_SCENARIO: an Agent holds `sessionMessages:manage` on itself, so every procedure that asks for it is listed here: renaming one of an Agent's sessions, and sending a message into one of them. No runtime call asks for it. A new procedure fails here until a person has read what it lets an Agent do to its own sessions.
  it("asks for sessionMessages:manage in two procedures only, each decided on the Agent", () => {
    expect(
      Object.fromEntries(
        procedures
          .filter(
            ([, { access }]) => access?.permission === "sessionMessages:manage",
          )
          .map(([path, { access }]) => [path, access?.on]),
      ),
    ).toEqual({
      "sessions.rename": "agent",
      "sessions.sendMessage": "agent",
    });
    expect(RUNTIME_PERMISSIONS).not.toContain("sessionMessages:manage");
  });

  // TEST_SCENARIO: an Agent holds `ownerRequests:manage` on itself, so every procedure that asks for it is listed here: asking the owner to type a secret for the Agent, and proposing a network rule for it, each answered by the owner alone. No runtime call asks for it. A new procedure fails here until a person has read what it lets an Agent ask.
  it("asks for ownerRequests:manage in two procedures only, each decided on the Agent", () => {
    expect(
      Object.fromEntries(
        procedures
          .filter(
            ([, { access }]) => access?.permission === "ownerRequests:manage",
          )
          .map(([path, { access }]) => [path, access?.on]),
      ),
    ).toEqual({
      "connections.requestAgentSecret": "agent",
      "egressRules.propose": "agent",
    });
    expect(RUNTIME_PERMISSIONS).not.toContain("ownerRequests:manage");
  });

  // TEST_SCENARIO: a procedure that needs only a read permission is a query or a subscription, never a mutation, so whoever may read can never change anything through it.
  it("never lets a read permission change anything", () => {
    const changingReads = procedures.filter(
      ([, { type, access }]) =>
        type === "mutation" && access?.permission?.endsWith(":read") === true,
    );
    expect(changingReads.map(([path]) => path)).toEqual([]);
  });

  // TEST_SCENARIO: the declaration of every procedure is the one the record lists; any change to what a procedure needs, or to the permission some of its inputs need instead, is a changed line of that file.
  it("declares for each procedure what the record lists", () => {
    const found = Object.fromEntries(
      [...procedures]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([path, { type, access }]) => [
          path,
          `${type} ${access?.permission} on ${access?.on}${
            access?.opens === undefined ? "" : `, or ${access.opens} by input`
          }`,
        ]),
    );
    if (process.env.RECORD_ACCESS_DECISIONS === "1")
      writeFileSync(RECORD, `${JSON.stringify(found, null, 2)}\n`);
    expect(found).toEqual(JSON.parse(readFileSync(RECORD, "utf8")));
  });
});
