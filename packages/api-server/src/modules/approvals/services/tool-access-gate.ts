import type { ToolRule } from "api-server-api";
import { securityLog } from "../../../core/security-log.js";
import { readGatewayBody, type GatewayBody } from "../domain/check-body.js";
import {
  readMcpRequestBody,
  type JsonRpcId,
} from "../domain/mcp-tool-calls.js";
import {
  batchedToolCalls,
  bodyNotCheckedRefusal,
  channelLimitRefusal,
  dataRefusedToolCall,
  dataTooLargeToCheck,
  dataTooManyCalls,
  dataUncheckedToolCalls,
  methodRefusal,
  refusedToolCalls,
  undecidedToolCalls,
  unheldConnectionRefusal,
  unnamedToolCall,
  twoHostsAsk,
  unplacedGrantRefusal,
  unreadableRequestRefusal,
  unreadOperationRulesRefusal,
  type ToolAccessRefusal,
} from "../domain/tool-access-refusal.js";
import type { AgentIdentityResolver } from "./ext-authz-gate.js";

export interface ToolAccessConnection {
  readonly connectionId: string;
  readonly connectionName: string;
  readonly templateId: string;
}

/* UNIT_BOUNDARY_DESCRIPTION: the channel limit's own check of one tool call, made before the tool-access policy is asked: refused by a channel-limited grant, named by `connection`, `by` its channel limit or by rules for single operations of the tool that the policy cannot apply to it on this host; else the own tool rule of a channel-limited grant the policy cannot see on the host, for a read of one of its channels, with its rank, or null. For an Agent with Sentry on, whose every call the policy decides, `unplaced` names instead the first such grant, which refuses the call, since the policy cannot place it. */
export type ToolAccessChannelStep =
  | {
      readonly refused: true;
      readonly by: "channel" | "operation rules";
      readonly connection: ToolAccessConnection;
    }
  | {
      readonly refused: false;
      readonly unseen: {
        readonly rule: Exclude<ToolRule, "ask_once">;
        readonly connection: ToolAccessConnection;
        readonly rank: number;
      } | null;
      readonly unplaced?: ToolAccessConnection;
    };

// UNIT_BOUNDARY_DESCRIPTION: what limits the tool calls of one request. The fields name the Connection a refusal names when it is about no single tool. `channelLimited` says a channel limit limits the request, which also refuses its resources and prompts requests. `channelStep` is the channel limit's check of one call. `deciders` are the Connections to ask the tool-access policy about for the Agent's tool rules (null: every grant on the host), none when the policy sees no grant of the Agent there. `rank` answers a grant's place among those that decide the request, for a tie. `subject` answers one of the Agent's Connections whose grants decide the request, by id, or null. `attributed` answers the Connection a call with a rule goes to. `operationsOfCall` reads the operations of one call from its arguments as those Connections read them, each with its Template's own operations over the shipped ones.
export interface ToolAccessRules extends ToolAccessConnection {
  readonly channelLimited: boolean;
  channelStep(tool: string, args: unknown): ToolAccessChannelStep;
  readonly deciders: readonly (string | null)[];
  subject(connectionId: string): ToolAccessConnection | null;
  attributed(
    rule: ToolRule,
    deciding: ToolAccessConnection,
  ): ToolAccessConnection;
  rank(connectionId: string): number;
  operationsOfCall(tool: string, args: unknown): readonly string[];
}

/* UNIT_BOUNDARY_DESCRIPTION: one person an Agent acts for, as the policy reads them: their Keycloak username and the realm roles of their sign-in. */
export interface ToolAccessPerson {
  readonly username: string;
  readonly roles: readonly string[];
}

/* UNIT_BOUNDARY_DESCRIPTION: the question the tool-access policy answers for one tool call: the Agent, the Connection whose grant decides it or null for every grant on the host, the host the limit was found on, the tool, and the operations the call does as the Connections that decide it read them from its arguments (`ToolAccessRules.operationsOfCall`; none for a tool that does one thing). The people the Agent acts for, or null when nobody is behind the call (a scheduled run, a channel turn without a signed-in Sender). `sentry` is the gate's one answer for the request whether the Agent has Sentry on; the policy takes it in place of its pushed list, so the gate and the policy never decide one request by two answers. */
export interface ToolAccessQuery {
  readonly agent: string;
  /* UNIT_BOUNDARY_DESCRIPTION: set for a Restricted Agent, whom nobody may leave an allowance that is remembered: the policy then follows no remembered allow of an Ask once rule and names no rule to remember, so such a rule asks on every call. Left out for every other Agent. */
  readonly restricted?: true;
  readonly connection: string | null;
  readonly host: string;
  readonly tool: string;
  readonly operations: readonly string[];
  readonly people: readonly ToolAccessPerson[] | null;
  readonly sentry?: boolean;
}

/* UNIT_BOUNDARY_DESCRIPTION: whom an Agent acts for in the Session that made a call, from the ACP relay's record of open turns in this process: the Senders the relay itself stamped, never one a client claims. `sessionToken` is the Session token the call carried, or null for none, which acts for nobody, as does a token that does not verify, one of another Agent, or one whose reference the Agent's runtime does not know. */
export interface ToolAccessPeople {
  of(
    agentId: string,
    sessionToken: string | null,
  ): Promise<readonly ToolAccessPerson[]>;
}

/* UNIT_BOUNDARY_DESCRIPTION: a remembered answer of an Ask once rule, which a decision followed. */
export interface RememberedToolAnswer {
  readonly verdict: "allow" | "deny";
  readonly answeredBy: string;
  readonly answeredAt: string;
}

/* UNIT_BOUNDARY_DESCRIPTION: a restrict of the company security policy, or of the Agent's own policy, that refused a call: its sentence, the person the Agent acts for who does not meet it, or null when nobody is behind the call, and the roles any one of which they would need. */
export interface CompanyRuleRefusal {
  readonly text: string;
  readonly person: string | null;
  readonly roles: readonly string[];
}

/* UNIT_BOUNDARY_DESCRIPTION: where the rule that decided a tool call came from: the Agent's description, with its words, or a person's setting (also one copied from the release before), with who set it. */
export interface ToolRuleSource {
  readonly origin: "description" | "user" | "migrated";
  readonly reason: string | null;
  readonly by: string | null;
}

/* UNIT_BOUNDARY_DESCRIPTION: the policy's answer to one tool call. Decided: the verdict, its reason, the Connections whose rules gave it (the deciding one first), the operation of the call that decided it, when a rule of one operation did, the Ask once rules without an answer that it read (by id), whose answer is remembered when the call asks, the remembered answer the deciding rule followed, if any, where the deciding rule of a grant came from, the restrict of the company security policy or of the Agent's own policy that refused it, if one did, and the data version it was made from. Undecided: the policy could not be reached, answered something that is not a decision, or decided from data older than the last change, so the call is refused. */
export type ToolAccessDecision =
  | {
      readonly kind: "decided";
      readonly verdict: "allow" | "ask" | "deny";
      readonly reason: string;
      readonly connections: readonly string[];
      readonly operation?: string;
      readonly remember: readonly string[];
      readonly answer?: RememberedToolAnswer;
      readonly setFrom?: ToolRuleSource;
      readonly company?: CompanyRuleRefusal;
      readonly agentPolicy?: CompanyRuleRefusal;
      readonly version: number;
    }
  | { readonly kind: "undecided"; readonly reason: string };

/* UNIT_BOUNDARY_DESCRIPTION: the tool-access policy, in the OPA sidecar, which decides each tool call from the tool rules. */
export interface ToolAccessDecisions {
  decide(query: ToolAccessQuery): Promise<ToolAccessDecision>;
}

/* UNIT_BOUNDARY_DESCRIPTION: the question Sentry's data check answers for one tool call the policy allowed or asks about: the Agent, by id and name, the Connection whose grant decided the call, the host, the tool and its operations, the people the Agent acts for (null for nobody), and the call's arguments as the body the gateway sent carries them. */
export interface DataCheckQuery {
  readonly agent: { readonly id: string; readonly name: string };
  readonly connection: { readonly id: string; readonly name: string };
  readonly host: string;
  readonly tool: string;
  readonly operations: readonly string[];
  readonly people: readonly ToolAccessPerson[] | null;
  readonly arguments: unknown;
}

/* UNIT_BOUNDARY_DESCRIPTION: the data check's answer for one tool call. Allow: no data rule of the company security policy refuses the data. Deny: the call carries data a data rule refuses; `policy` are the policy's own sentences that refuse it and `carries` says, in plain words, what data the call carries. Undecided: no verdict could be had (the check unreachable, no answer in time, or an answer that is not a verdict), so the call is refused. */
export type DataCheckVerdict =
  | { readonly kind: "allow" }
  | {
      readonly kind: "deny";
      readonly policy: readonly string[];
      readonly carries: string;
    }
  | { readonly kind: "undecided"; readonly reason: string };

/* UNIT_BOUNDARY_DESCRIPTION: Sentry's data check, which an Agent with Sentry on asks after the policy allowed a tool call or before it asks for an approval. Whether the Agent has Sentry on is the request's one answer (`ToolAccessLimits.sentry`); `sentryAgent` answers only the Agent's name. The data rules themselves are Sentry's and never reach the platform; the gate acts only on the verdict. */
export interface DataCheck {
  sentryAgent(agentId: string): Promise<{ readonly name: string }>;
  check(query: DataCheckQuery): Promise<DataCheckVerdict>;
}

// UNIT_BOUNDARY_DESCRIPTION: the tool-access limits of one Agent, read from the database once for each request, so a change of the owner's rules holds from the next request and one check never reads twice.
export interface ToolAccessConnections {
  forAgent(agentId: string): Promise<ToolAccessLimits>;
}

// UNIT_BOUNDARY_DESCRIPTION: the Agent's grants as one read saw them. `limiting` answers what limits the tool calls of a request to a host, where `connectionId` is the Connection the gateway says the request names, or null; null as the answer means nothing limits the request. `held` answers a Connection whose grant has a rule other than allow, on any host, or null when the Agent holds none. `granted` answers whether the Agent holds a grant of one Connection, by id. `sentry` says the Agent has Sentry on, so the tool-access policy decides its every call: then every grant limits (`limiting`, `held`), and the gate checks a request on every host it names.
export interface ToolAccessLimits {
  limiting(request: {
    host: string;
    connectionId: string | null;
  }): ToolAccessRules | null;
  held(): ToolAccessConnection | null;
  granted(connectionId: string): boolean;
  readonly sentry?: boolean;
}

type EgressIdentity = NonNullable<
  Awaited<ReturnType<AgentIdentityResolver["resolve"]>>
>;

export interface ToolAccessGateInput {
  agentId: string;
  identity: EgressIdentity;
  via: string | undefined;
  host: string;
  /* UNIT_BOUNDARY_DESCRIPTION: whether the request came over TLS. A gateway that checks a body sends the server name with every TLS request of its chains, so a TLS request without one comes from a gateway that has not restarted yet. */
  tls: boolean;
  /* UNIT_BOUNDARY_DESCRIPTION: the server name of the TLS session the request came on, when the gateway sent it. The gateway picks the chain and its credential by that name, and the agent writes the Host header freely, so the limit is looked up for both names. */
  tlsHost: string | null;
  method: string;
  path: string;
  connectionId: string | null;
  body: GatewayBody | undefined;
  /* UNIT_BOUNDARY_DESCRIPTION: the Session token the request carried in the header every Connection's MCP entry of the runtime writes, or null when it carried none. The gateway removes the header before the request goes upstream. */
  sessionToken?: string | null;
}

// UNIT_BOUNDARY_DESCRIPTION: one `tools/call` of a tool whose rule for this Agent is ask, which the gate holds as a tool-call approval. `connection` is the Connection whose grant gave the rule. `host` is the host the refusals name, `id` the call's JSON-RPC id, and `arguments` the call's arguments as sent. `operation` is the operation of the call whose rule asked, when a rule of one operation did. `askOnceRules` are the Ask once rules that asked, by id, whose answer the approval's answer is remembered as; empty when only Ask always rules asked.
export interface HeldToolCall {
  readonly connection: ToolAccessConnection;
  readonly host: string;
  readonly tool: string;
  readonly arguments: unknown;
  readonly id: JsonRpcId | undefined;
  readonly operation?: string;
  readonly askOnceRules: readonly string[];
}

export type ToolAccessGateOutcome =
  | { readonly kind: "pass"; readonly connectionIds: readonly string[] }
  | {
      readonly kind: "refuse";
      readonly response: ToolAccessRefusal;
      /* UNIT_BOUNDARY_DESCRIPTION: set when the request is refused only because the policy could not decide a tool call just now, which a retry can pass. */
      readonly undecided?: true;
    }
  | { readonly kind: "hold"; readonly toolCall: HeldToolCall };

/* UNIT_BOUNDARY_DESCRIPTION: what the check of a released request found, made again before the request goes. `held`: it may go. `unheld`: the Agent no longer holds a grant of a Connection the request names, or the check now refuses or holds the request. `undecided`: the policy could not decide a tool call of the request just now, which says nothing about the grant, so the caller answers with `response`, the retry answer of that check, and uses up no approval for it. */
export type ToolAccessRecheck =
  | { readonly kind: "held" }
  | { readonly kind: "unheld" }
  | { readonly kind: "undecided"; readonly response: ToolAccessRefusal };

export interface ToolAccessReleased {
  agentId: string;
  connectionIds: readonly string[];
  input?: ToolAccessGateInput;
  toolCallApproved?: boolean;
}

export interface ToolAccessGate {
  check(input: ToolAccessGateInput): Promise<ToolAccessGateOutcome>;
  /**
   * UNIT_BOUNDARY_DESCRIPTION: whether a request an approval released may still go: every Connection it names is still one the Agent holds a grant of, and, when the caller passes the request's own input, the whole check still passes. A channel limit the owner changed while the call waited is then refused, and the refusal of that check is the one the caller reads. A check that now holds the request passes only when the caller says the request's tool call was approved, since no second approval may be filed for a released request. A check the policy could not decide is told apart from a grant that is gone.
   */
  recheck(input: ToolAccessReleased): Promise<ToolAccessRecheck>;
  /* UNIT_BOUNDARY_DESCRIPTION: whether `recheck` finds the request held, for a caller that refuses it the same way whatever else was found. */
  stillHeld(input: ToolAccessReleased): Promise<boolean>;
}

const PASS: ToolAccessGateOutcome = { kind: "pass", connectionIds: [] };

/* UNIT_BOUNDARY_DESCRIPTION: what the data check is asked about for one host of a request the gate would pass or hold: its tool calls, each with the Connection whose grant gave its rule, the host, the people the Agent acts for, and what a refusal answers and logs. */
interface DataQuestion {
  readonly calls: readonly {
    readonly name: string;
    readonly operations: readonly string[];
    readonly arguments: unknown;
    readonly connection: ToolAccessConnection;
  }[];
  readonly host: string;
  readonly people: readonly ToolAccessPerson[] | null;
  readonly ids: readonly JsonRpcId[];
  readonly batch: boolean;
  readonly logged: { readonly tools: readonly (string | null)[] };
}

const RULE_OF_VERDICT = {
  allow: "allow",
  ask: "ask",
  deny: "block",
} as const;

const STRICTNESS = { allow: 0, ask: 1, block: 2 } as const;

interface DecidedRule {
  readonly rule: "allow" | "ask" | "block" | "undecided";
  readonly connection: ToolAccessConnection;
  readonly reason: string;
  readonly rank?: number;
  readonly operation?: string;
  readonly remember: readonly string[];
  readonly answer?: RememberedToolAnswer;
  readonly setFrom?: ToolRuleSource;
  readonly company?: CompanyRuleRefusal;
  readonly agentPolicy?: CompanyRuleRefusal;
}

function ruleOfDecision(
  limit: ToolAccessRules,
  decision: ToolAccessDecision,
): DecidedRule {
  if (decision.kind === "undecided")
    return {
      rule: "undecided",
      connection: limit,
      reason: decision.reason,
      remember: [],
    };
  const [deciding] = decision.connections;
  const connection = deciding === undefined ? null : limit.subject(deciding);
  if (!connection)
    return {
      rule: "undecided",
      connection: limit,
      reason:
        "the policy named no Connection whose grant limits this request in the database",
      remember: [],
    };
  const rule = RULE_OF_VERDICT[decision.verdict];
  return {
    rule,
    connection: limit.attributed(rule, connection),
    reason: decision.reason,
    rank: limit.rank(connection.connectionId),
    ...(decision.operation !== undefined
      ? { operation: decision.operation }
      : {}),
    remember: decision.remember,
    ...(decision.answer ? { answer: decision.answer } : {}),
    ...(decision.company ? { company: decision.company } : {}),
    ...(decision.agentPolicy ? { agentPolicy: decision.agentPolicy } : {}),
    ...(decision.setFrom ? { setFrom: decision.setFrom } : {}),
  };
}

const BODILESS_METHODS: ReadonlySet<string> = new Set([
  "GET",
  "HEAD",
  "OPTIONS",
  "DELETE",
]);

const NO_CHAIN_METHODS: ReadonlySet<string> = new Set(["CONNECT", "*"]);

const MAX_LOGGED_NAME = 100;
const MAX_LOGGED_TOOLS = 5;
const MAX_DATA_CHECKED_CALLS = 16;
const TOO_LARGE_TO_CHECK = "the arguments are too large to classify";

// UNIT_BOUNDARY_DESCRIPTION: the JSON-RPC methods a channel-limited grant sends, besides notifications. Every other method is refused under the limit, because its answer is not a read of one of the picked channels.
const CHANNEL_LIMIT_METHODS: ReadonlySet<string> = new Set([
  "initialize",
  "ping",
  "tools/list",
  "tools/call",
]);

// UNIT_BOUNDARY_DESCRIPTION: the tool access step of the ext_authz gate, which holds an Agent to the tool access of its grant of an MCP Connection. The tool-access policy in the OPA sidecar decides each tool of the Agent's own grants: allow passes, ask holds the call as a tool-call approval, and deny refuses it at once as a blocked tool. An Ask once rule with a remembered answer follows it: a remembered deny is refused with a text that says the call was denied before, by whom and when, and a call held for an Ask once rule names the rules its answer is remembered for. For an Agent with Sentry on, every call of a request the gate would pass or hold is then put to Sentry's data check, before any approval is asked for, so an approval never releases data the check refuses: a call that carries data a rule of the company security policy refuses is refused with the policy's sentence, and a call the check gives no verdict for is refused with a retry. A request of more than 16 tool calls is refused before the check is asked, with no retry, since the check reads one call at a time for every Agent, and so is a call whose data the check says is too large to read. The check is asked once the request's every host is decided, so a call the gate refuses on any host never reaches it, and it is asked once per request: the checks made again before a released request goes do not ask it again, since the body is the same. A tool the policy cannot decide (the sidecar unreachable, an answer that is not a decision, a decision from data older than the last change, or one that names no Connection the database shows limiting the request) refuses the whole body with a retry, so the step fails closed. The database still says which grants limit a request; the policy says what each tool call gets. A grant its owner limited to some Slack channels limits more: only a tool call whose channel argument is one of those channel ids gets the grant's rule, every other tool call is refused under the channel limit, before the policy is asked, and so is any JSON-RPC method other than `initialize`, `ping`, `tools/list`, `tools/call` and a notification, while a client's own answer to the server passes. A read of a picked channel on a channel-limited grant the policy cannot see on the host is refused too when the grant has rules for single operations of the tool, since only the policy reads those rules. For a request that a grant limits, it reads the whole body the gateway sent. A body with a `tools/call` of a blocked tool is refused, also in a batch. A body of one `tools/call` of a tool that asks is answered with a hold, which the gate files as a tool-call approval; a batch that holds such a call is refused, since one approval answers one call. A call that names no tool is refused, since its rule cannot be told. A body whose tool calls are all allowed passes, also in a batch, and names the Connections whose grants gave those rules, so the gate checks them again before it releases the request. A refusal is an error the agent can read, and it answers every request of a batch, since no part of a refused body is sent. The limit is looked up for the TLS server name as well as for the Host header, so a forged Host does not skip it. For an Agent with Sentry on, the request is checked on both names and the strictest outcome stands, a call that asks on both is refused, since one approval answers one Connection, and a TLS request without a server name is refused with the restart's retry while the Agent holds a grant. A request that the gateway's address step names a Connection for, one this Agent holds no grant of, is refused rather than sent: the gateway may still carry that Connection's credential until it reloads, and spending it is what no grant rules. The grant is the Agent's own, which is the one its gateway mounts the credential from. A gateway that has not yet restarted onto the body check sends no server name, so the Host header alone could hide the Connection's MCP host: while the Agent holds a limiting grant, a TLS request that can carry a body and comes without a server name is refused with the restart's retry. A POST with no body in the check is refused too, even when its headers declare none, because an HTTP/2 request can carry a body without a length header; so is a body read in part or one that is not strict JSON, since a call could hide in it. Every other request passes on to the gate's other checks.
export function createToolAccessGate(deps: {
  connections: ToolAccessConnections;
  /* UNIT_BOUNDARY_DESCRIPTION: whether an Agent is a Restricted Agent, for its Ask once rules, which then ask on every call and remember no answer. A mark that cannot be read counts as set. Absent, no Agent is restricted. */
  isRestricted?: (agentId: string) => Promise<boolean>;
  decisions: ToolAccessDecisions;
  people: ToolAccessPeople;
  dataCheck?: DataCheck;
}): ToolAccessGate {
  function refuse(
    input: ToolAccessGateInput,
    connection: Pick<ToolAccessConnection, "connectionId">,
    reason: string,
    response: ToolAccessRefusal,
    detail: Record<string, unknown> = {},
  ): Extract<ToolAccessGateOutcome, { kind: "refuse" }> {
    securityLog("warn", "egress.decision", {
      category: "egress",
      actor: input.identity.ownerSub,
      actorKind: "agent",
      surface: "ext-authz",
      agentId: input.identity.agentId,
      target: input.host,
      decision: "deny",
      reason,
      detail: {
        method: input.method,
        path: input.path.split("?")[0],
        basis: "tool-access",
        connectionId: connection.connectionId,
        status: response.status,
        via: input.via,
        ...detail,
      },
    });
    return { kind: "refuse", response };
  }

  function limitOf(
    input: ToolAccessGateInput,
    limits: ToolAccessLimits,
  ): { limit: ToolAccessRules; host: string } | null {
    const hosts = new Set(
      input.tlsHost === null ? [input.host] : [input.tlsHost, input.host],
    );
    for (const host of hosts) {
      const limit = limits.limiting({
        host,
        connectionId: input.connectionId,
      });
      if (limit) return { limit, host };
    }
    return null;
  }

  function gatewayNotRestarted(
    input: ToolAccessGateInput,
    limits: ToolAccessLimits,
  ): ToolAccessGateOutcome {
    if (
      input.tlsHost !== null ||
      !input.tls ||
      BODILESS_METHODS.has(input.method) ||
      NO_CHAIN_METHODS.has(input.method)
    )
      return PASS;
    const held = limits.held();
    if (!held) return PASS;
    return refuse(
      input,
      held,
      "tool-access-server-name-missing",
      bodyNotCheckedRefusal({ ...held, host: input.host }),
    );
  }

  async function limitsOf(
    input: Pick<ToolAccessGateInput, "agentId" | "identity" | "connectionId">,
  ): Promise<ToolAccessLimits | null> {
    const caller = await deps.connections.forAgent(input.agentId);
    if (input.connectionId === null || caller.granted(input.connectionId))
      return caller;
    return null;
  }

  /* UNIT_BOUNDARY_DESCRIPTION: the data check of the calls of a request the gate would pass or hold, on every host it was decided on: a refusal when the request carries more calls than the check is asked about for one request, when the check denies a call (the first deny wins), says a call's data is too large to check (with no retry, since the same call is refused again), or gives no verdict for one, else null. An install without a data check, or a request whose one answer says the Agent has Sentry off (`sentry`), is not asked. An Agent that cannot be read refuses, as no verdict does. */
  async function dataRefusal(
    input: ToolAccessGateInput,
    sentry: boolean,
    questions: readonly DataQuestion[],
  ): Promise<ToolAccessGateOutcome | null> {
    const check = deps.dataCheck;
    const [first] = questions;
    if (!check || !first || !sentry) return null;
    const calls = Math.max(
      ...questions.map((question) => question.calls.length),
    );
    if (calls > MAX_DATA_CHECKED_CALLS)
      return refuse(
        input,
        first.calls[0]!.connection,
        "tool-access-data-too-many-calls",
        dataTooManyCalls(
          { ...first.calls[0]!.connection, host: first.host },
          {
            calls,
            max: MAX_DATA_CHECKED_CALLS,
            ids: first.ids,
            batch: first.batch,
          },
        ),
        { ...first.logged, source: "company-data" },
      );
    const asked = questions.flatMap((question) =>
      question.calls.map((call) => ({ question, call })),
    );
    let named: { readonly name: string };
    try {
      named = await check.sentryAgent(input.agentId);
    } catch (error) {
      const reason = `the Agent could not be read: ${error instanceof Error ? error.message : String(error)}`;
      return unchecked(input, first, first.calls[0]!.connection, reason);
    }
    const verdicts = await Promise.all(
      asked.map(async ({ question, call }) => {
        try {
          return {
            question,
            call,
            verdict: await check.check({
              agent: { id: input.agentId, name: named.name },
              connection: {
                id: call.connection.connectionId,
                name: call.connection.connectionName,
              },
              host: question.host,
              tool: call.name,
              operations: call.operations,
              people: question.people,
              arguments: call.arguments,
            }),
          };
        } catch (error) {
          return {
            question,
            call,
            verdict: {
              kind: "undecided" as const,
              reason: error instanceof Error ? error.message : String(error),
            },
          };
        }
      }),
    );
    for (const { question, call, verdict } of verdicts)
      if (verdict.kind === "deny")
        return refuse(
          input,
          call.connection,
          "tool-access-data-denied",
          dataRefusedToolCall(
            { ...call.connection, host: question.host },
            {
              refused: {
                tool: call.name,
                ...(call.operations.length === 1
                  ? { operation: call.operations[0]! }
                  : {}),
              },
              policy: verdict.policy,
              carries: verdict.carries,
              ids: question.ids,
              batch: question.batch,
            },
          ),
          {
            ...question.logged,
            source: "company-data",
            why: verdict.policy.join(" "),
          },
        );
    for (const { question, call, verdict } of verdicts)
      if (
        verdict.kind === "undecided" &&
        verdict.reason.includes(TOO_LARGE_TO_CHECK)
      )
        return refuse(
          input,
          call.connection,
          "tool-access-data-too-large",
          dataTooLargeToCheck(
            { ...call.connection, host: question.host },
            { ids: question.ids, batch: question.batch },
          ),
          {
            ...question.logged,
            source: "company-data",
            why: verdict.reason,
          },
        );
    for (const { question, call, verdict } of verdicts)
      if (verdict.kind === "undecided")
        return unchecked(input, question, call.connection, verdict.reason);
    return null;
  }

  function unchecked(
    input: ToolAccessGateInput,
    question: DataQuestion,
    connection: ToolAccessConnection,
    reason: string,
  ): ToolAccessGateOutcome {
    return refuse(
      input,
      connection,
      "tool-access-data-undecided",
      dataUncheckedToolCalls(
        { ...connection, host: question.host },
        { ids: question.ids, batch: question.batch },
      ),
      { ...question.logged, source: "company-data", why: reason },
    );
  }

  async function check(
    input: ToolAccessGateInput,
    asksData: boolean,
  ): Promise<ToolAccessGateOutcome> {
    const limits = await limitsOf(input);
    if (!limits)
      return refuse(
        input,
        { connectionId: input.connectionId! },
        "tool-access-connection-unheld",
        unheldConnectionRefusal({ host: input.host }),
      );
    if (limits.sentry === true) return checkEveryHost(input, limits, asksData);
    const found = limitOf(input, limits);
    if (!found) return gatewayNotRestarted(input, limits);
    return (await checkOn(input, limits, found)).outcome;
  }

  /* UNIT_BOUNDARY_DESCRIPTION: the check of a request of an Agent with Sentry on, whose every call the tool-access policy decides. The request is checked on every host it names, the TLS server name and the Host header, each with that host's limit, and the strictest outcome stands: a refusal on one host refuses it (the TLS server name's first), else a hold on one host holds it, else it passes with the Connections of every host. A call that would be held on both hosts is refused instead, since one approval answers one Connection's ask. Only then is the data check asked, about the calls of every host, so a call the gate refuses on one host never reaches it. A TLS request that can carry a body and comes without a server name is refused with the restart's retry while the Agent holds a grant, as where no limit is found, since the Host header alone does not say where the gateway sends it. */
  async function checkEveryHost(
    input: ToolAccessGateInput,
    limits: ToolAccessLimits,
    asksData: boolean,
  ): Promise<ToolAccessGateOutcome> {
    const unnamed = gatewayNotRestarted(input, limits);
    if (unnamed.kind === "refuse") return unnamed;
    const hosts = new Set(
      input.tlsHost === null ? [input.host] : [input.tlsHost, input.host],
    );
    const holds: HeldToolCall[] = [];
    const passed: string[] = [];
    const questions: DataQuestion[] = [];
    for (const host of hosts) {
      const limit = limits.limiting({ host, connectionId: input.connectionId });
      if (!limit) continue;
      const { outcome, data } = await checkOn(input, limits, { limit, host });
      if (outcome.kind === "refuse") return outcome;
      if (data) questions.push(data);
      if (outcome.kind === "hold") holds.push(outcome.toolCall);
      else passed.push(...outcome.connectionIds);
    }
    const [first, second] = holds;
    if (first && second)
      return refuse(
        input,
        second.connection,
        "tool-access-ask-two-hosts",
        twoHostsAsk(
          { ...first.connection, host: first.host },
          { ...second.connection, host: second.host },
          { tool: first.tool, id: first.id },
        ),
        { tools: [first.tool.slice(0, MAX_LOGGED_NAME)] },
      );
    const refused = asksData
      ? await dataRefusal(input, limits.sentry === true, questions)
      : null;
    if (refused) return refused;
    if (first) return { kind: "hold", toolCall: first };
    return { kind: "pass", connectionIds: [...new Set(passed)] };
  }

  async function checkOn(
    input: ToolAccessGateInput,
    limits: ToolAccessLimits,
    found: { limit: ToolAccessRules; host: string },
  ): Promise<{
    readonly outcome: ToolAccessGateOutcome;
    readonly data: DataQuestion | null;
  }> {
    const decided = await decideOn(input, limits, found);
    return "outcome" in decided ? decided : { outcome: decided, data: null };
  }

  /* UNIT_BOUNDARY_DESCRIPTION: the tool-access check of a request on one host it names, with that host's limit: a refusal, or the pass or hold the policy gave with the calls the data check is then asked about. */
  async function decideOn(
    input: ToolAccessGateInput,
    limits: ToolAccessLimits,
    found: { limit: ToolAccessRules; host: string },
  ): Promise<
    | ToolAccessGateOutcome
    | {
        readonly outcome: ToolAccessGateOutcome;
        readonly data: DataQuestion;
      }
  > {
    const { limit } = found;
    const shown = { ...limit, host: found.host };

    if (BODILESS_METHODS.has(input.method)) return PASS;
    if (input.method !== "POST")
      return refuse(
        input,
        limit,
        "tool-access-method",
        methodRefusal(shown, input.method),
      );

    const body = readGatewayBody(input.body);
    if (body.kind === "absent" || body.kind === "unsent") {
      return body.kind === "unsent" && !body.declared
        ? refuse(
            input,
            limit,
            "tool-access-body-missing",
            unreadableRequestRefusal(shown),
          )
        : refuse(
            input,
            limit,
            "tool-access-body-not-sent",
            bodyNotCheckedRefusal(shown),
          );
    }
    const request =
      body.kind === "unreadable" ? body : readMcpRequestBody(body.text);
    if (request.kind === "unreadable")
      return refuse(
        input,
        limit,
        "tool-access-body-unreadable",
        unreadableRequestRefusal(shown),
      );

    const calls = request.messages.flatMap((message) =>
      message.toolCall ? [{ ...message.toolCall, id: message.id }] : [],
    );
    const ids = request.messages.flatMap((message) =>
      message.request && message.id !== undefined ? [message.id] : [],
    );
    const logged = {
      tools: calls.map((call) => call.name?.slice(0, MAX_LOGGED_NAME) ?? null),
    };

    if (limit.channelLimited) {
      const refusedMethods = request.messages.flatMap((message) =>
        message.method !== undefined &&
        !CHANNEL_LIMIT_METHODS.has(message.method) &&
        !message.method.startsWith("notifications/")
          ? [message.method]
          : [],
      );
      if (refusedMethods.length > 0)
        return refuse(
          input,
          limit,
          "tool-access-channel-limit",
          channelLimitRefusal(shown, {
            refused: refusedMethods,
            ids,
            batch: request.batch,
          }),
          { basis: "channel-limit", methods: refusedMethods },
        );
    }

    if (calls.length === 0) return PASS;

    const named = calls.flatMap((call) => {
      if (call.name === null) return [];
      const operations = limit.operationsOfCall(call.name, call.arguments);
      return [
        {
          ...call,
          name: call.name,
          operations,
          asked: JSON.stringify([call.name, operations]),
        },
      ];
    });
    const questions = new Map(
      named.map((call) => [
        call.asked,
        { tool: call.name, operations: call.operations },
      ]),
    );

    const actingFor = (
      await deps.people.of(input.agentId, input.sessionToken ?? null)
    ).map(({ username, roles }) => ({ username, roles }));
    const people = actingFor.length === 0 ? null : actingFor;
    const restricted =
      deps.isRestricted !== undefined &&
      (await deps.isRestricted(input.agentId).catch(() => true));

    const stepped = named.map((call) => ({
      ...call,
      step: limit.channelStep(call.name, call.arguments),
    }));
    const refusedBy = (by: "channel" | "operation rules") =>
      stepped.flatMap((call) =>
        call.step.refused && call.step.by === by
          ? [{ ...call, connection: call.step.connection }]
          : [],
      );
    const limited = refusedBy("channel");
    const [firstLimited] = limited;
    if (firstLimited) {
      const refused = limited.map((call) => call.name);
      return refuse(
        input,
        firstLimited.connection,
        "tool-access-channel-limit",
        channelLimitRefusal(
          { ...firstLimited.connection, host: found.host },
          { refused, ids, batch: request.batch },
        ),
        {
          basis: "channel-limit",
          tools: refused
            .slice(0, MAX_LOGGED_TOOLS)
            .map((name) => name.slice(0, MAX_LOGGED_NAME)),
        },
      );
    }

    const unread = refusedBy("operation rules");
    const [firstUnread] = unread;
    if (firstUnread) {
      const refused = unread.map((call) => call.name);
      return refuse(
        input,
        firstUnread.connection,
        "tool-access-unread-operation-rules",
        unreadOperationRulesRefusal(
          { ...firstUnread.connection, host: found.host },
          { refused, ids, batch: request.batch },
        ),
        {
          basis: "operation-rules",
          tools: refused
            .slice(0, MAX_LOGGED_TOOLS)
            .map((name) => name.slice(0, MAX_LOGGED_NAME)),
        },
      );
    }

    const unplaced = stepped.flatMap((call) =>
      !call.step.refused && call.step.unplaced
        ? [{ ...call, connection: call.step.unplaced }]
        : [],
    );
    const [firstUnplaced] = unplaced;
    if (firstUnplaced) {
      const refused = unplaced.map((call) => call.name);
      return refuse(
        input,
        firstUnplaced.connection,
        "tool-access-unplaced-grant",
        unplacedGrantRefusal(
          { ...firstUnplaced.connection, host: found.host },
          { refused, ids, batch: request.batch },
        ),
        {
          basis: "channel-limit-unplaced",
          tools: refused
            .slice(0, MAX_LOGGED_TOOLS)
            .map((name) => name.slice(0, MAX_LOGGED_NAME)),
        },
      );
    }

    const ruleOf = async (
      tool: string,
      operations: readonly string[],
    ): Promise<DecidedRule> => {
      if (limit.deciders.length === 0)
        return {
          rule: "allow",
          connection: limit.attributed("allow", limit),
          reason: "the policy sees no grant of the Agent on this host",
          remember: [],
        };
      let strictest: DecidedRule | undefined;
      for (const connection of limit.deciders) {
        const decided = ruleOfDecision(
          limit,
          await deps.decisions.decide({
            agent: input.agentId,
            ...(restricted ? { restricted: true as const } : {}),
            connection,
            host: found.host,
            tool,
            operations,
            people,
            sentry: limits.sentry === true,
          }),
        );
        if (decided.rule === "undecided") return decided;
        if (
          !strictest ||
          STRICTNESS[decided.rule] >
            STRICTNESS[strictest.rule as keyof typeof STRICTNESS]
        )
          strictest = decided;
      }
      return strictest!;
    };
    const decisions = new Map(
      await Promise.all(
        [...questions].map(
          async ([asked, { tool, operations }]) =>
            [asked, await ruleOf(tool, operations)] as const,
        ),
      ),
    );
    const ruled = stepped.map((call) => {
      const policy = decisions.get(call.asked)!;
      const unseen = call.step.refused ? null : call.step.unseen;
      return {
        ...call,
        ...(policy.rule !== "undecided" &&
        unseen &&
        (STRICTNESS[unseen.rule] > STRICTNESS[policy.rule] ||
          (STRICTNESS[unseen.rule] === STRICTNESS[policy.rule] &&
            unseen.rank < (policy.rank ?? Infinity)))
          ? {
              rule: unseen.rule,
              connection: unseen.connection,
              reason: "the own tool rule of a channel-limited grant",
              remember: [],
            }
          : policy),
      };
    });

    const [undecided] = ruled.filter((call) => call.rule === "undecided");
    if (undecided) {
      const refused = refuse(
        input,
        limit,
        "tool-access-undecided",
        undecidedToolCalls(shown, {
          ids,
          batch: request.batch,
          call: { tool: undecided.name, operations: undecided.operations },
        }),
        { ...logged, why: undecided.reason },
      );
      return { ...refused, undecided: true };
    }

    const blocked = ruled.filter((call) => call.rule === "block");
    const [firstBlocked] = blocked;
    if (firstBlocked) {
      const tools = blocked.map((call) => call.name);
      const refused = blocked.map((call) => ({
        tool: call.name,
        ...(call.operation !== undefined ? { operation: call.operation } : {}),
      }));
      return refuse(
        input,
        firstBlocked.connection,
        "tool-access-blocked",
        refusedToolCalls(
          { ...firstBlocked.connection, host: found.host },
          {
            refused,
            ids,
            batch: request.batch,
            ...(tools.length === 1 && firstBlocked.answer
              ? { deniedBefore: firstBlocked.answer }
              : {}),
            ...(firstBlocked.setFrom ? { setFrom: firstBlocked.setFrom } : {}),
            ...(firstBlocked.company ? { company: firstBlocked.company } : {}),
            ...(firstBlocked.agentPolicy
              ? { agentPolicy: firstBlocked.agentPolicy }
              : {}),
          },
        ),
        {
          tools: tools.map((name) => name.slice(0, MAX_LOGGED_NAME)),
          why: firstBlocked.reason,
          ...(firstBlocked.answer ? { remembered: true } : {}),
          ...(firstBlocked.company ? { source: "company" } : {}),
          ...(firstBlocked.agentPolicy ? { source: "agent-policy" } : {}),
        },
      );
    }

    if (ruled.length < calls.length)
      return refuse(
        input,
        limit,
        "tool-access-unnamed",
        unnamedToolCall(shown, { ids, batch: request.batch }),
        logged,
      );

    const data: DataQuestion = {
      calls: ruled,
      host: found.host,
      people,
      ids,
      batch: request.batch,
      logged,
    };
    const asked = ruled.find((call) => call.rule === "ask");
    if (!asked)
      return {
        outcome: {
          kind: "pass",
          connectionIds: [
            ...new Set(
              ruled
                .map((call) => call.connection.connectionId)
                .filter((id) => limits.granted(id)),
            ),
          ],
        },
        data,
      };
    if (request.batch)
      return refuse(
        input,
        asked.connection,
        "tool-access-ask-batch",
        batchedToolCalls({ ...asked.connection, host: found.host }, { ids }),
        logged,
      );
    return {
      outcome: {
        kind: "hold",
        toolCall: {
          connection: asked.connection,
          host: found.host,
          tool: asked.name,
          arguments: asked.arguments,
          id: asked.id,
          ...(asked.operation !== undefined
            ? { operation: asked.operation }
            : {}),
          askOnceRules: asked.remember,
        },
      },
      data,
    };
  }

  async function recheck({
    agentId,
    connectionIds,
    input,
    toolCallApproved = false,
  }: ToolAccessReleased): Promise<ToolAccessRecheck> {
    if (connectionIds.length > 0) {
      const limits = await deps.connections.forAgent(agentId);
      if (!connectionIds.every((id) => limits.granted(id)))
        return { kind: "unheld" };
    }
    if (input) {
      const outcome = await check(input, false);
      if (outcome.kind === "refuse")
        return outcome.undecided
          ? { kind: "undecided", response: outcome.response }
          : { kind: "unheld" };
      if (outcome.kind === "hold" && !toolCallApproved)
        return { kind: "unheld" };
    }
    return { kind: "held" };
  }

  return {
    recheck,
    stillHeld: async (released) => (await recheck(released)).kind === "held",
    check: (input) => check(input, true),
  };
}
