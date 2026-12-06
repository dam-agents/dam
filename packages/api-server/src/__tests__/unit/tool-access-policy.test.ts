// TEST_OVERVIEW: the tool-access policy that the chart ships for the OPA sidecar gives every tool call the verdict the gate gave in TypeScript before the decision moved to OPA, so no Agent gains or loses a tool, and follows the remembered answers of Ask once rules as the gate tests' fake does. The api-server pushes the tool rules as rows, with each Connection's MCP host, its Template's default tool mode and its read tools, and the policy decides from them: for every tool mode of the Connection or none, a Template with its own read list or none, every grant access (each read rule, each rule of every other tool, and no override or each rule for one tool, Ask always and Ask once among them) or none, with no remembered answer, an allow or a deny for every Ask once rule, or a mix, a read tool, a write tool and a tool the list does not name, and for a host with two granted Connections, whether the request names one, the other, or neither. A tool that does several things through its arguments is decided per operation: for every rule of the tool or none, every rule of one operation or none (Ask once with and without answers among them), a second operation blocked or not, the tool as a read tool or not, and calls of no operation, one operation, an operation with no rule, two operations and the unknown operation. A tool a Template defines in its own operations is decided the same way, with the operations its Connection reads from each call. The verdict, which grant and which operation decided it, the Ask once rules it would remember and the answer it followed are the same. The company security policy's rules are applied on top as the TypeScript fake applies them, for the operation calls under every set of company rules (an operation rule, a whole-tool rule, an Agent rule, a rule of another host or Agent, none) and the people one tester, one developer, both, nobody and an empty list, on an Agent with Sentry on or off: the verdict, the deciding rule's operation, the sentence and the person named are the same.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type {
  Connection,
  GrantToolAccess,
  ToolAnswerRule,
  ToolMode,
  ToolOperationsDefinition,
  ToolRule,
} from "api-server-api";
import type { ToolAccessTemplate } from "../../modules/connections/domain/tool-access.js";
import type { ToolAccessQuery } from "../../modules/approvals/services/tool-access-gate.js";
import { toolOperationsOf } from "../../modules/connections/domain/tool-access.js";
import { createOpaClient } from "../../modules/tool-policy/infrastructure/opa-client.js";
import {
  TOOL_ACCESS_DATA_PATH,
  TOOL_ACCESS_DECISION_PATH,
} from "../../modules/tool-policy/infrastructure/opa-tool-decisions.js";
import {
  companyDataOf,
  previousToolAccessDecision,
  startOpa,
  withCompanyRules,
  type TestCompanyRules,
  toolAccessDataOfGrants,
  type AnsweredGrant,
  type RunningOpa,
  type TestToolAnswer,
} from "../helpers/opa.js";

const HOST = "mcp.example.com";
const READ_LIST = ["notes_search", "notes_read"];
const TOOLS = ["notes_read", "notes_write", "notes_new_tool"];
const RULES: readonly ToolRule[] = ["allow", "ask", "ask_once", "block"];
const MODES: readonly (ToolMode | undefined)[] = [
  undefined,
  "allow-all",
  "read-only",
  "needs-approval",
];

const TICKET_WRITE: ToolOperationsDefinition = {
  ticket_write: {
    operations: [
      {
        name: "resolve",
        when: { equals: { argument: "action", words: ["resolve"] } },
      },
      { name: "comment", when: { present: "comment" } },
    ],
    unknown: { equals: { argument: "action", words: ["delete"] } },
  },
};

const templates = {
  notes: {
    toolAccess: { readTools: READ_LIST },
    defaultToolMode: "read-only",
    authKind: "oauth",
    contributions: [] as ToolAccessTemplate["contributions"],
  },
  asking: {
    defaultToolMode: "needs-approval",
    authKind: "oauth",
    contributions: [] as ToolAccessTemplate["contributions"],
  },
  tickets: {
    toolOperations: TICKET_WRITE,
    authKind: "oauth",
    contributions: [] as ToolAccessTemplate["contributions"],
  },
} as const;
const TEMPLATE_IDS = ["notes", "asking", "custom"] as const;
const templateOf = (id: string) =>
  id in templates ? templates[id as keyof typeof templates] : undefined;

function everyAccess(): (GrantToolAccess | null)[] {
  const accesses: (GrantToolAccess | null)[] = [null];
  for (const read of RULES)
    for (const write of RULES)
      for (const override of [null, ...RULES])
        accesses.push({
          read,
          write,
          overrides: override ? { notes_read: override } : {},
        });
  return accesses;
}

function connectionOf(
  id: string,
  templateId: string,
  mode: ToolMode | undefined,
  host = HOST,
): Connection {
  return {
    id,
    ownerId: "owner",
    templateId,
    name: id,
    inputs: {},
    auth: {
      kind: "oauth",
      clientId: "cid",
      scopes: [],
      accessTokenRef: { storeId: "test", path: id, field: "access_token" },
    },
    contributions: [
      {
        kind: "egress-inject",
        host,
        headerName: "Authorization",
        valueFormat: "Bearer {value}",
      },
      { kind: "mcp-entry", name: id, url: `https://${host}/mcp` },
    ],
    toolAccess: {
      ...(mode ? { mode } : {}),
      tools: [
        { name: "notes_read", readOnly: true },
        { name: "notes_write", readOnly: false },
      ],
      listedAt: null,
      listError: null,
    },
  } as unknown as Connection;
}

function askOnceRulesOf(access: GrantToolAccess | null): ToolAnswerRule[] {
  if (!access) return [];
  return [
    ...(access.read === "ask_once" ? [{ group: "read" as const }] : []),
    ...(access.write === "ask_once" ? [{ group: "write" as const }] : []),
    ...Object.entries(access.overrides).flatMap(([tool, rule]) =>
      rule === "ask_once" ? [{ tool }] : [],
    ),
    ...Object.entries(access.operations ?? {}).flatMap(([tool, rules]) =>
      Object.entries(rules).flatMap(([operation, rule]) =>
        rule === "ask_once" ? [{ tool, operation }] : [],
      ),
    ),
  ];
}

/* UNIT_BOUNDARY_DESCRIPTION: the remembered answers a grant access is tried with: none, and where it has Ask once rules, an allow for each, a deny for each, and allow and deny in turn. */
function everyAnswers(
  access: GrantToolAccess | null,
): (readonly TestToolAnswer[])[] {
  const rules = askOnceRulesOf(access);
  if (rules.length === 0) return [[]];
  return [
    [],
    rules.map((rule) => ({ rule, verdict: "allow" as const })),
    rules.map((rule) => ({ rule, verdict: "deny" as const })),
    rules.map((rule, i) => ({
      rule,
      verdict: i % 2 === 0 ? ("allow" as const) : ("deny" as const),
    })),
  ];
}

interface Case {
  readonly grants: readonly AnsweredGrant[];
  readonly connection: string | null;
  readonly tool: string;
  readonly operations?: readonly string[];
}

function singleConnectionCases(): Case[] {
  const cases: Case[] = [];
  let n = 0;
  for (const templateId of TEMPLATE_IDS)
    for (const mode of MODES)
      for (const access of everyAccess())
        for (const answers of everyAnswers(access)) {
          const id = `one-${n++}`;
          const grants = [
            {
              connection: connectionOf(id, templateId, mode),
              toolAccess: access,
              channels: null,
              answers,
            },
          ];
          for (const tool of TOOLS) {
            cases.push({ grants, connection: id, tool });
            cases.push({ grants, connection: null, tool });
          }
        }
  return cases;
}

function twoConnectionCases(): Case[] {
  const cases: Case[] = [];
  const accesses = everyAccess().filter((_, i) => i % 3 === 0);
  let n = 0;
  for (const first of accesses)
    for (const second of accesses) {
      const a = `two-${n}-a`;
      const b = `two-${n}-b`;
      const away = `two-${n++}-away`;
      const grants = [
        {
          connection: connectionOf(a, "notes", "needs-approval"),
          toolAccess: first,
          channels: null,
          answers: everyAnswers(first)[n % 4] ?? [],
        },
        {
          connection: connectionOf(b, "custom", undefined),
          toolAccess: second,
          channels: null,
        },
        {
          connection: connectionOf(
            away,
            "custom",
            "read-only",
            "other.example.com",
          ),
          toolAccess: null,
          channels: null,
        },
      ];
      for (const tool of TOOLS)
        for (const connection of [null, a, b, away])
          cases.push({ grants, connection, tool });
    }
  return cases;
}

const OPERATION_SETS: readonly (readonly string[])[] = [
  [],
  ["close"],
  ["label"],
  ["edit"],
  ["close", "label"],
  ["unknown"],
  ["label", "unknown"],
];

function operationAccesses(
  tool: string,
  [first, second]: readonly [string, string],
): (GrantToolAccess | null)[] {
  const accesses: (GrantToolAccess | null)[] = [null];
  for (const read of RULES)
    for (const write of RULES)
      for (const own of [null, ...RULES])
        for (const one of [null, ...RULES])
          for (const two of [null, "block"] as const) {
            const operations = {
              ...(one ? { [first]: one } : {}),
              ...(two ? { [second]: two } : {}),
            };
            accesses.push({
              read,
              write,
              overrides: own ? { [tool]: own } : {},
              ...(Object.keys(operations).length > 0
                ? { operations: { [tool]: operations } }
                : {}),
            });
          }
  return accesses;
}

/* UNIT_BOUNDARY_DESCRIPTION: the calls of one tool, each as the operations its Connection reads from it, on a Connection of the Template given, under every rule of the tool and of two of its operations. The shipped issue_write of a custom MCP server is tried with every set of operations a call can do; a tool a Template defines with the operations its own definition reads from each call. */
function operationCases(
  templateId: string,
  tool: string,
  ruled: readonly [string, string],
  sets: readonly (readonly string[])[],
  every = 1,
): Case[] {
  const cases: Case[] = [];
  let n = 0;
  for (const readOnly of [false, true])
    for (const access of operationAccesses(tool, ruled).filter(
      (_, i) => i % every === 0,
    )) {
      const id = `ops-${templateId}-${n++}`;
      const connection = connectionOf(id, templateId, "needs-approval");
      const grants = [
        {
          connection: {
            ...connection,
            toolAccess: {
              ...connection.toolAccess!,
              tools: [{ name: tool, readOnly }],
            },
          },
          toolAccess: access,
          channels: null,
          answers: everyAnswers(access)[n % 4] ?? [],
        },
      ];
      for (const operations of sets)
        cases.push({ grants, connection: id, tool, operations });
    }
  return cases;
}

function issueWriteCases(): Case[] {
  return operationCases(
    "custom",
    "issue_write",
    ["close", "label"],
    OPERATION_SETS,
  );
}

const TICKET_CALLS: readonly Record<string, unknown>[] = [
  { action: "resolve" },
  { comment: "c" },
  { action: "resolve", comment: "c" },
  { action: "reopen" },
  { action: "delete", comment: "c" },
];

function ticketCases(): Case[] {
  const operations = toolOperationsOf(templates.tickets);
  return operationCases(
    "tickets",
    "ticket_write",
    ["resolve", "comment"],
    [
      [],
      ...TICKET_CALLS.map((args) =>
        operations.operationsOfCall("ticket_write", args),
      ),
    ],
    3,
  );
}

describe("the tool-access policy", () => {
  let opa: RunningOpa;
  beforeAll(async () => {
    opa = await startOpa();
  });
  afterAll(async () => {
    await opa.stop();
  });

  // TEST_SCENARIO: every combination the gate decided before, each under an Agent of its own in one push of the data. For each, the real policy's verdict and the grants it names as deciding are those of the earlier TypeScript decision.
  it(
    "decides every tool call as the gate did before",
    { timeout: 120_000 },
    async () => {
      const cases = [
        ...singleConnectionCases(),
        ...twoConnectionCases(),
        ...issueWriteCases(),
        ...ticketCases(),
      ];
      const byAgent = Object.fromEntries(
        cases.map((c, i) => [`agent-${i}`, c.grants]),
      );
      const client = createOpaClient({ url: opa.url, timeoutMs: 30_000 });
      await client.putData(TOOL_ACCESS_DATA_PATH, {
        ...toolAccessDataOfGrants(byAgent, templateOf),
        version: 1,
      });
      const mismatches: unknown[] = [];
      const queue = cases.map((c, i) => ({ c, i }));
      await Promise.all(
        Array.from({ length: 8 }, async () => {
          for (let next = queue.shift(); next; next = queue.shift()) {
            const query: ToolAccessQuery = {
              agent: `agent-${next.i}`,
              connection: next.c.connection,
              host: HOST,
              tool: next.c.tool,
              operations: next.c.operations ?? [],
              people: null,
            };
            const want = previousToolAccessDecision(
              byAgent,
              templateOf,
              query,
              1,
            );
            const got = (await client.evaluate(
              TOOL_ACCESS_DECISION_PATH,
              query,
            )) as typeof want;
            const shape = (d: typeof want) => ({
              verdict: d.verdict,
              rules: d.rules.map((rule) => rule.connection),
              operation: d.rules[0]?.operation ?? null,
              remember: d.rules.flatMap((rule) => rule.remember ?? []),
              answer: d.rules[0]?.answer?.verdict ?? null,
              version: d.version,
            });
            if (JSON.stringify(shape(got)) !== JSON.stringify(shape(want)))
              mismatches.push({ query, want: shape(want), got: shape(got) });
          }
        }),
      );
      expect(cases.length).toBeGreaterThan(20_000);
      expect(mismatches.slice(0, 5)).toEqual([]);
    },
  );

  // TEST_SCENARIO: the operation calls under every set of company rules and every set of people, on Agents with Sentry on and off, in one push. For each, the real policy and the TypeScript fake give the same verdict, deciding operation, sentence and person.
  it(
    "applies the company rules as the fake does",
    { timeout: 120_000 },
    async () => {
      const rule = (
        id: string,
        operations: TestCompanyRules["rules"][number]["operations"],
        agents: readonly string[],
        roles: readonly string[],
      ) => ({ id, text: `${id}.`, operations, agents, roles });
      const RULE_SETS: TestCompanyRules["rules"][] = [
        [],
        [
          rule(
            "Only testers may close",
            [{ host: HOST, tool: "issue_write", operation: "close" }],
            [],
            ["tester"],
          ),
        ],
        [
          rule(
            "Developers and testers write issues",
            [{ host: HOST, tool: "issue_write", operation: null }],
            [],
            ["developer", "tester"],
          ),
          rule(
            "Only testers may label",
            [{ host: HOST, tool: "issue_write", operation: "label" }],
            [],
            ["tester"],
          ),
        ],
        [rule("This Agent is for testers", [], ["AGENT"], ["tester"])],
        [
          rule(
            "Elsewhere only testers",
            [
              {
                host: "other.example.com",
                tool: "issue_write",
                operation: null,
              },
            ],
            ["someone-else"],
            ["tester"],
          ),
        ],
      ];
      const PEOPLE: ToolAccessQuery["people"][] = [
        null,
        [],
        [{ username: "bob", roles: ["tester"] }],
        [{ username: "alice", roles: ["developer"] }],
        [
          { username: "bob", roles: ["tester"] },
          { username: "alice", roles: ["developer"] },
        ],
      ];
      const base = issueWriteCases().filter((_, i) => i % 11 === 0);
      const cases = base.flatMap((c) =>
        PEOPLE.flatMap((people) =>
          [true, false].map((sentry) => ({ c, people, sentry })),
        ),
      );
      const agentOf = (i: number) => `company-agent-${i}`;
      const byAgent = Object.fromEntries(
        cases.map((k, i) => [agentOf(i), k.c.grants]),
      );
      const sentryAgents = cases.flatMap((k, i) =>
        k.sentry ? [agentOf(i)] : [],
      );
      const everyAgent = cases.map((_, i) => agentOf(i));
      const client = createOpaClient({ url: opa.url, timeoutMs: 30_000 });
      const mismatches: unknown[] = [];
      for (const [set, ruleSet] of RULE_SETS.entries()) {
        const company: TestCompanyRules = {
          rules: ruleSet.map((r) => ({
            ...r,
            agents: r.agents.includes("AGENT") ? everyAgent : r.agents,
          })),
          sentryAgents,
        };
        await client.putData(TOOL_ACCESS_DATA_PATH, {
          ...toolAccessDataOfGrants(byAgent, templateOf),
          ...companyDataOf(company),
          version: set + 2,
        });
        const queue = cases.map((k, i) => ({ k, i }));
        await Promise.all(
          Array.from({ length: 8 }, async () => {
            for (let next = queue.shift(); next; next = queue.shift()) {
              const query: ToolAccessQuery = {
                agent: agentOf(next.i),
                connection: next.k.c.connection,
                host: HOST,
                tool: next.k.c.tool,
                operations: next.k.c.operations ?? [],
                people: next.k.people,
              };
              const want = withCompanyRules(
                previousToolAccessDecision(byAgent, templateOf, query, set + 2),
                company,
                query,
              );
              const got = (await client.evaluate(
                TOOL_ACCESS_DECISION_PATH,
                query,
              )) as typeof want;
              const shape = (d: typeof want) => ({
                verdict: d.verdict,
                operation: d.rules[0]?.operation ?? null,
                text: d.rules[0]?.company?.text ?? null,
                person: d.rules[0]?.company?.person ?? null,
                company: d.rules[0]?.company !== undefined,
              });
              if (JSON.stringify(shape(got)) !== JSON.stringify(shape(want)))
                mismatches.push({
                  set,
                  query,
                  want: shape(want),
                  got: shape(got),
                });
            }
          }),
        );
      }
      expect(cases.length).toBeGreaterThan(1_000);
      expect(mismatches.slice(0, 5)).toEqual([]);
    },
  );
});
