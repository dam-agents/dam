import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import {
  UNKNOWN_OPERATION,
  type GrantToolAccess,
  type ToolAnswerRule,
  type ToolRule,
} from "api-server-api";
import {
  grantAccessOf,
  mcpServerOf,
  readToolsOf,
  type GrantedConnection,
  type ToolAccessTemplate,
} from "../../modules/connections/domain/tool-access.js";
import {
  toolAccessDataOf,
  type ScopedToolRule,
  type ToolAccessData,
} from "../../modules/connections/domain/tool-access-data.js";
import {
  answerRuleOf,
  rowsOfAccess,
  rowsOfMode,
  type ToolRuleRow,
} from "../../modules/connections/infrastructure/tool-rule-rows.js";
import {
  createOpaClient,
  type OpaClient,
} from "../../modules/tool-policy/infrastructure/opa-client.js";
import {
  createOpaToolDecisions,
  TOOL_ACCESS_DATA_PATH,
} from "../../modules/tool-policy/infrastructure/opa-tool-decisions.js";
import type {
  ToolAccessDecisions,
  ToolAccessQuery,
} from "../../modules/approvals/services/tool-access-gate.js";

export const TOOL_ACCESS_POLICY = fileURLToPath(
  new URL("../../../../../helm/policy/tool_access.rego", import.meta.url),
);

export interface RunningOpa {
  readonly url: string;
  stop(): Promise<void>;
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() =>
        typeof address === "object" && address
          ? resolve(address.port)
          : reject(new Error("no port")),
      );
    });
  });
}

async function healthy(url: string, child: ChildProcess): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null)
      throw new Error(`opa exited with ${child.exitCode}`);
    try {
      if ((await fetch(`${url}/health`)).ok) return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  throw new Error("opa did not become healthy");
}

/* UNIT_BOUNDARY_DESCRIPTION: a real OPA server on a free loopback port, or the one given to start it again where it was, with the chart's tool-access policy loaded, as the api-server's sidecar runs it. The `opa` binary is the mise tool of the repo. */
export async function startOpa(
  opts: { port?: number } = {},
): Promise<RunningOpa> {
  const port = opts.port ?? (await freePort());
  const url = `http://127.0.0.1:${port}`;
  const child = spawn(
    "opa",
    [
      "run",
      "--server",
      `--addr=127.0.0.1:${port}`,
      "--log-level=error",
      "--skip-version-check",
      TOOL_ACCESS_POLICY,
    ],
    { stdio: ["ignore", "ignore", "inherit"] },
  );
  await healthy(url, child);
  return {
    url,
    async stop() {
      if (child.exitCode !== null) return;
      const exited = new Promise((resolve) => child.once("exit", resolve));
      child.kill();
      await exited;
    },
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: a remembered answer of one Ask once rule of a grant, as the tests hold it. */
export interface TestToolAnswer {
  readonly rule: ToolAnswerRule;
  readonly verdict: "allow" | "deny";
  readonly answeredBy?: string;
  readonly answeredAt?: string;
}

/* UNIT_BOUNDARY_DESCRIPTION: where one rule of a grant came from, as the tests hold it: a rule no origin names is set by `user-1`. */
export interface TestToolOrigin {
  readonly rule: ToolAnswerRule;
  readonly origin: "description" | "user" | "migrated";
  readonly reason?: string;
  readonly updatedBy?: string;
}

/* UNIT_BOUNDARY_DESCRIPTION: a grant as the tests hold it, with the remembered answers of its Ask once rules and where its rules came from. */
export interface AnsweredGrant extends GrantedConnection {
  readonly answers?: readonly TestToolAnswer[];
  readonly origins?: readonly TestToolOrigin[];
}

const TEST_ANSWERED_AT = "2026-12-06T10:00:00.000Z";

function answerRuleKey(rule: ToolAnswerRule): string {
  if ("group" in rule) return rule.group;
  return "operation" in rule
    ? `tool:${rule.tool}:${rule.operation}`
    : `tool:${rule.tool}`;
}

function sameAnswerRule(a: ToolAnswerRule, b: ToolAnswerRule): boolean {
  return answerRuleKey(a) === answerRuleKey(b);
}

/* UNIT_BOUNDARY_DESCRIPTION: the id the test data gives the row of one rule of a grant, so a test can name the rules a decision remembers. */
export function testRuleIdOf(
  agentId: string,
  connectionId: string,
  rule: ToolAnswerRule,
): string {
  return `${agentId}|${connectionId}|${answerRuleKey(rule)}`;
}

function rowIdOf(
  agentId: string | null,
  connectionId: string,
  row: ToolRuleRow,
): string {
  const rule = answerRuleOf(row);
  return agentId !== null && rule
    ? testRuleIdOf(agentId, connectionId, rule)
    : `${agentId ?? "mode"}|${connectionId}|${row.toolGroup ?? row.tool}`;
}

/* UNIT_BOUNDARY_DESCRIPTION: the policy's data for Agents' grants as the gate tests write them: each Connection's tool mode as its two mode rows, and each grant's tool access as its rows, the way the repository stores them, with the ids `testRuleIdOf` gives and each grant's remembered answers on their rows. */
export function toolAccessDataOfGrants(
  byAgent: Readonly<Record<string, readonly AnsweredGrant[]>>,
  templateOf: (templateId: string) => ToolAccessTemplate | null | undefined,
): ToolAccessData {
  const connections = new Map(
    Object.values(byAgent)
      .flat()
      .map((grant) => [grant.connection.id, grant.connection] as const),
  );
  const scoped = (
    connectionId: string,
    agentId: string,
    access: GrantToolAccess | null,
    answers: readonly TestToolAnswer[],
    origins: readonly TestToolOrigin[],
  ): ScopedToolRule[] =>
    (access ? rowsOfAccess(access) : []).map((row) => {
      const rule = answerRuleOf(row);
      const answer = rule
        ? answers.find((a) => sameAnswerRule(a.rule, rule))
        : undefined;
      const origin = rule
        ? origins.find((o) => sameAnswerRule(o.rule, rule))
        : undefined;
      return {
        ...row,
        id: rowIdOf(agentId, connectionId, row),
        connectionId,
        agentId,
        origin: origin?.origin ?? "user",
        reason: origin?.reason ?? null,
        updatedBy: origin?.updatedBy ?? "user-1",
        answer: answer
          ? {
              verdict: answer.verdict,
              answeredBy: answer.answeredBy ?? "user-1",
              answeredAt: new Date(answer.answeredAt ?? TEST_ANSWERED_AT),
            }
          : null,
      };
    });
  const rules: ScopedToolRule[] = [
    ...[...connections.values()].flatMap((connection) => {
      const mode = connection.toolAccess?.mode;
      return mode
        ? rowsOfMode(mode).map((row) => ({
            ...row,
            id: rowIdOf(null, connection.id, row),
            connectionId: connection.id,
            agentId: null,
            origin: "user" as const,
            reason: null,
            updatedBy: connection.ownerId,
            answer: null,
          }))
        : [];
    }),
    ...Object.entries(byAgent).flatMap(([agentId, grants]) =>
      grants.flatMap((grant) =>
        scoped(
          grant.connection.id,
          agentId,
          grant.toolAccess,
          grant.answers ?? [],
          grant.origins ?? [],
        ),
      ),
    ),
  ];
  return toolAccessDataOf(
    {
      connections: [...connections.values()],
      grants: Object.entries(byAgent).flatMap(([agentId, grants]) =>
        grants.map((grant) => ({ agentId, connectionId: grant.connection.id })),
      ),
      rules,
    },
    templateOf,
  );
}

/* UNIT_BOUNDARY_DESCRIPTION: the gate's tool-access decisions from a real OPA, with every change pushed before the next decision: decisions run one at a time, and each first writes the data the test holds now under a new version, as the api-server's sync does on a change, then asks the policy through the same adapter the api-server uses. */
export function opaDecisionsOf(
  opa: RunningOpa,
  dataOf: () => ToolAccessData,
): ToolAccessDecisions {
  const client = createOpaClient({ url: opa.url });
  let version = 0;
  const decisions = createOpaToolDecisions({
    opa: client,
    requiredVersion: () => version,
    refill: () => {},
  });
  let tail: Promise<unknown> = Promise.resolve();
  return {
    decide(query) {
      const decided = tail.then(async () => {
        version += 1;
        await client.putData(TOOL_ACCESS_DATA_PATH, { ...dataOf(), version });
        return decisions.decide(query);
      });
      tail = decided.catch(() => {});
      return decided;
    },
  };
}

const VERDICT_OF_RULE = {
  allow: "allow",
  ask: "ask",
  ask_once: "ask",
  block: "deny",
} as const satisfies Record<ToolRule, "allow" | "ask" | "deny">;
const STRICTNESS = { allow: 0, ask: 1, deny: 2 } as const;

/* UNIT_BOUNDARY_DESCRIPTION: the decision the gate made in TypeScript before the policy moved to OPA, in the policy's answer shape: for each tool call (its tool and its operations), the strictest rule among the grants that decide the request (the named grant on the host, else every grant there), with the first grant that gives it as the deciding rule. An operation with a rule of its own takes it, any other follows its tool's rule, and the unknown operation the stricter of its tool's rule and the rule of every other tool; a call of no operation is decided as the whole tool, at least as strict as each rule of its operations. An Ask once rule follows its remembered answer; the deciding rule names the Ask once rules without an answer the call read (remember), the answer it followed, and the operation that decided it. A named Connection the Agent holds no grant of, or no grant on the host, is the policy's deny with no rule. The policy's own table tests and a comparison with a real OPA over every combination prove the two agree, so the gate tests can use it with no I/O. */
export function previousToolAccessDecision(
  byAgent: Readonly<Record<string, readonly AnsweredGrant[]>>,
  templateOf: (templateId: string) => ToolAccessTemplate | null | undefined,
  input: ToolAccessQuery,
  version: number,
): {
  verdict: "allow" | "ask" | "deny";
  reason: string;
  rules: {
    connection: string;
    operation?: string;
    remember?: string[];
    answer?: {
      verdict: "allow" | "deny";
      answered_by: string;
      answered_at: string;
    };
  }[];
  version: number;
} {
  const held = byAgent[input.agent] ?? [];
  const onHost = held.filter(
    (grant) => mcpServerOf(grant.connection)?.host === input.host,
  );
  const named = onHost.find(
    (grant) => grant.connection.id === input.connection,
  );
  const subjects = named ? [named] : onHost;
  const stale =
    (input.connection !== null &&
      !held.some((grant) => grant.connection.id === input.connection)) ||
    subjects.length === 0;
  if (stale) return { verdict: "deny", reason: "stale", rules: [], version };
  const ruled = subjects.map((grant) => {
    const template = templateOf(grant.connection.templateId);
    const access = grantAccessOf(grant, template);
    const readTools = readToolsOf(grant.connection, template);
    const connection = grant.connection.id;
    const own = grant.toolAccess !== null;
    const ruleAt = (scope: ToolAnswerRule): ToolRule =>
      "group" in scope
        ? access[scope.group]
        : "operation" in scope
          ? access.operations![scope.tool]![scope.operation]!
          : access.overrides[scope.tool]!;
    const answerAt = (scope: ToolAnswerRule) =>
      own && ruleAt(scope) === "ask_once"
        ? grant.answers?.find((a) => sameAnswerRule(a.rule, scope))
        : undefined;
    const verdictAt = (scope: ToolAnswerRule) =>
      answerAt(scope)?.verdict ?? VERDICT_OF_RULE[ruleAt(scope)];
    const strictest = (scopes: readonly ToolAnswerRule[]) =>
      scopes
        .map(verdictAt)
        .reduce((a, b) => (STRICTNESS[b] > STRICTNESS[a] ? b : a));
    const toolScope: ToolAnswerRule = Object.hasOwn(
      access.overrides,
      input.tool,
    )
      ? { tool: input.tool }
      : { group: readTools.includes(input.tool) ? "read" : "write" };
    const opRules = Object.hasOwn(access.operations ?? {}, input.tool)
      ? access.operations![input.tool]!
      : {};
    const opScopes = Object.keys(opRules).map((operation): ToolAnswerRule => ({
      tool: input.tool,
      operation,
    }));
    type Ruled = {
      verdict: "allow" | "ask" | "deny";
      decidedBy: readonly ToolAnswerRule[];
      read: readonly ToolAnswerRule[];
      operation?: string;
    };
    const ruledOf = (): Ruled[] => {
      if (input.operations.length === 0) {
        const base: ToolAnswerRule[] =
          "tool" in toolScope || opScopes.length === 0
            ? [toolScope]
            : [{ group: "read" }, { group: "write" }];
        const read = [...base, ...opScopes];
        return [{ verdict: strictest(read), decidedBy: read, read }];
      }
      return input.operations.map((operation) => {
        const read: ToolAnswerRule[] =
          operation === UNKNOWN_OPERATION
            ? [{ group: "write" }, toolScope]
            : Object.hasOwn(opRules, operation)
              ? [{ tool: input.tool, operation }]
              : [toolScope];
        return { verdict: strictest(read), decidedBy: read, read, operation };
      });
    };
    const ruled = ruledOf();
    const verdict = ruled
      .map((r) => r.verdict)
      .reduce((a, b) => (STRICTNESS[b] > STRICTNESS[a] ? b : a));
    const deciding = ruled.find((r) => r.verdict === verdict)!;
    const remember = [
      ...new Set(
        ruled.flatMap((r) =>
          r.read.flatMap((scope) =>
            own && ruleAt(scope) === "ask_once" && !answerAt(scope)
              ? [testRuleIdOf(input.agent, connection, scope)]
              : [],
          ),
        ),
      ),
    ];
    const followed = deciding.decidedBy
      .map(answerAt)
      .find((answer) => answer && answer.verdict === verdict);
    return {
      connection,
      verdict,
      ...(own && deciding.operation ? { operation: deciding.operation } : {}),
      ...(own ? { remember } : {}),
      ...(followed
        ? {
            answer: {
              verdict: followed.verdict,
              answered_by: followed.answeredBy ?? "user-1",
              answered_at: followed.answeredAt ?? TEST_ANSWERED_AT,
            },
          }
        : {}),
    };
  });
  const top = Math.max(...ruled.map((r) => STRICTNESS[r.verdict]));
  const deciding = ruled.filter((r) => STRICTNESS[r.verdict] === top);
  return {
    verdict: deciding[0]!.verdict,
    reason: "previous",
    rules: deciding.map(({ verdict: _, ...r }) => r),
    version,
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: one rule of a policy a test holds, in the shape the policy's data takes it: a grant or a restrict (a restrict where no kind is given), its sentence, the operations it covers, empty for every one, and the realm roles it names. */
export interface TestPolicyRule {
  readonly id: string;
  readonly kind?: "grant" | "restrict";
  readonly text: string;
  readonly operations: readonly {
    readonly host: string;
    readonly tool: string;
    readonly operation: string | null;
  }[];
  readonly roles: readonly string[];
}

/* UNIT_BOUNDARY_DESCRIPTION: the company security policy's rules a test holds, each with the Agents it covers (empty for every one), the agent policy rules of each Agent, and the Agents with Sentry on, the only ones the policies decide. */
export interface TestCompanyRules {
  readonly rules: readonly (TestPolicyRule & {
    readonly agents: readonly string[];
  })[];
  readonly agentPolicies?: Readonly<Record<string, readonly TestPolicyRule[]>>;
  readonly sentryAgents: readonly string[];
}

/* UNIT_BOUNDARY_DESCRIPTION: the policies' rules as the policy's data carries them beside the tool rules. */
export function companyDataOf(company: TestCompanyRules) {
  return {
    company: { version: 1, rules: company.rules },
    agent_policies: Object.fromEntries(
      Object.entries(company.agentPolicies ?? {}).map(([agent, rules]) => [
        agent,
        { version: 1, rules },
      ]),
    ),
    sentry_agents: Object.fromEntries(
      company.sentryAgents.map((id) => [id, true] as const),
    ),
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: the company rules applied on top of a decision of the tool rules, in TypeScript, as the policy applies them, for restricts of the company only: a test that holds a grant or an agent policy rule is decided by the policy in a real OPA, and this throws. On an Agent with Sentry on (the question's answer, else the listed Agents), a rule covers a call whose Agent it names (or every Agent) and one of whose operations it names (the whole tool covers a call of no operation and every operation; one operation also covers the unknown operation), and every person the Agent acts for must hold one of its roles, nobody at all meeting none. A tool rule's deny and a stale copy stay as they are; an allow or an ask a covering rule is not met for becomes a deny that names the first rule and person, on the deciding grant. */
export function withCompanyRules(
  decision: ReturnType<typeof previousToolAccessDecision>,
  company: TestCompanyRules,
  input: ToolAccessQuery,
): ReturnType<typeof previousToolAccessDecision> & {
  rules: {
    company?: { text: string; person: string | null; roles: string[] };
  }[];
} {
  if (
    company.rules.some((rule) => rule.kind === "grant") ||
    Object.values(company.agentPolicies ?? {}).some((rules) => rules.length > 0)
  )
    throw new Error(
      "grants and agent policy rules are decided by the policy in a real OPA",
    );
  if (decision.verdict === "deny" || decision.rules.length === 0)
    return decision;
  if (!(input.sentry ?? company.sentryAgents.includes(input.agent)))
    return decision;
  const ops: (string | null)[] =
    input.operations.length > 0 ? [...input.operations] : [null];
  const people = input.people ?? [];
  for (const rule of company.rules) {
    if (rule.agents.length > 0 && !rule.agents.includes(input.agent)) continue;
    const covered =
      rule.operations.length === 0
        ? ops
        : ops.filter((op) =>
            rule.operations.some(
              (o) =>
                o.host.toLowerCase() === input.host.toLowerCase() &&
                o.tool === input.tool &&
                (o.operation === null ||
                  o.operation === op ||
                  op === UNKNOWN_OPERATION),
            ),
          );
    if (covered.length === 0) continue;
    const unmet =
      people.length === 0
        ? [null]
        : people
            .filter((p) => !rule.roles.some((r) => p.roles.includes(r)))
            .map((p) => p.username);
    const [person] = unmet;
    if (person === undefined) continue;
    const op = covered[0];
    return {
      verdict: "deny",
      reason: "company",
      rules: [
        {
          connection: decision.rules[0]!.connection,
          ...(op !== null && op !== undefined ? { operation: op } : {}),
          remember: [],
          company: { text: rule.text, person, roles: [...rule.roles] },
        },
      ],
      version: decision.version,
    };
  }
  return decision;
}

/* UNIT_BOUNDARY_DESCRIPTION: an OPA client faked at its HTTP boundary: it answers the tool-access decision from the grants the test holds at that moment, with the gate's earlier TypeScript decision, and resolves without I/O, so tests that step the gate a microtask at a time keep their timing. */
export function fakeOpaClient(
  grantsOf: () => Readonly<Record<string, readonly AnsweredGrant[]>>,
  templateOf: (templateId: string) => ToolAccessTemplate | null | undefined,
  companyOf?: () => TestCompanyRules,
): OpaClient {
  return {
    async putData() {},
    async evaluate(_path, input) {
      const decided = previousToolAccessDecision(
        grantsOf(),
        templateOf,
        input as ToolAccessQuery,
        0,
      );
      return companyOf
        ? withCompanyRules(decided, companyOf(), input as ToolAccessQuery)
        : decided;
    },
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: the gate's tool-access decisions through the api-server's own OPA adapter, over the fake client. */
export function fakeOpaDecisionsOf(
  grantsOf: () => Readonly<Record<string, readonly AnsweredGrant[]>>,
  templateOf: (templateId: string) => ToolAccessTemplate | null | undefined,
  companyOf?: () => TestCompanyRules,
): ToolAccessDecisions {
  return createOpaToolDecisions({
    opa: fakeOpaClient(grantsOf, templateOf, companyOf),
    requiredVersion: () => 0,
    refill: () => {},
  });
}
