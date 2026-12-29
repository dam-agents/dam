import type { ArgumentExpression } from "api-server-api";
import { match } from "ts-pattern";
import { securityLog } from "../../../core/security-log.js";
import { readGatewayBody, type GatewayBody } from "../domain/check-body.js";
import {
  readMcpRequestBody,
  type JsonRpcId,
  type McpMessage,
  type McpRequestBody,
} from "../domain/mcp-tool-calls.js";
import type {
  ToolAccessAgent,
  ToolAccessBody,
  ToolAccessCall,
  ToolAccessDecision,
  ToolAccessPolicy,
} from "../domain/tool-access-policy.js";
import {
  batchedToolCalls,
  bodyNotCheckedRefusal,
  channelLimitRefusal,
  methodRefusal,
  refusedToolCalls,
  undecidedRequestRefusal,
  unheldConnectionRefusal,
  unnamedToolCall,
  unreadableRequestRefusal,
  type ToolAccessRefusal,
} from "../domain/tool-access-refusal.js";
import type { AgentIdentityResolver } from "./ext-authz-gate.js";

export interface ToolAccessConnection {
  readonly connectionId: string;
  readonly connectionName: string;
  readonly templateId: string;
}

// UNIT_BOUNDARY_DESCRIPTION: the Agent's grants as the tool-access policy reads them, read from the database once for each request, so a change of the owner's rules holds from the next request and one check never reads twice.
export interface ToolAccessConnections {
  forAgent(agentId: string): Promise<ToolAccessAgent>;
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
}

// UNIT_BOUNDARY_DESCRIPTION: one `tools/call` of a tool whose rule for this Agent is ask, which the gate holds as a tool-call approval. `connection` is the Connection whose grant gave the rule. `host` is the host the refusals name, `id` the call's JSON-RPC id, `arguments` the call's arguments as sent, and `by` the expressions of the argument rule that made it ask, if one did.
export interface HeldToolCall {
  readonly connection: ToolAccessConnection;
  readonly host: string;
  readonly tool: string;
  readonly arguments: unknown;
  readonly id: JsonRpcId | undefined;
  readonly by?: readonly ArgumentExpression[] | undefined;
}

export type ToolAccessGateOutcome =
  | { readonly kind: "pass"; readonly connectionIds: readonly string[] }
  | { readonly kind: "refuse"; readonly response: ToolAccessRefusal }
  | { readonly kind: "hold"; readonly toolCall: HeldToolCall };

// UNIT_BOUNDARY_DESCRIPTION: thrown by a check the policy could not decide, the first one and the one before a release alike, once its cause is logged. `response` is the refusal the agent reads.
export class ToolAccessUndecided extends Error {
  constructor(readonly response: ToolAccessRefusal) {
    super("the tool access of the request could not be decided");
  }
}

export interface ToolAccessGate {
  check(input: ToolAccessGateInput): Promise<ToolAccessGateOutcome>;
  /**
   * UNIT_BOUNDARY_DESCRIPTION: whether a request an approval released may still go: every Connection it names is still one the Agent holds a grant of, and, when the caller passes the request's own input, the whole check still passes. A channel limit the owner changed while the call waited is then refused. A check that now holds the request passes only when the caller says the request's tool call was approved, since no second approval may be filed for a released request. It throws `ToolAccessUndecided` when the policy cannot decide.
   */
  stillHeld(input: {
    agentId: string;
    connectionIds: readonly string[];
    input?: ToolAccessGateInput;
    toolCallApproved?: boolean;
  }): Promise<boolean>;
}

const MAX_LOGGED_NAME = 100;
const UP_FRONT_BODY_BYTES = 2048;
const MAX_LOGGED_TOOLS = 5;

type ReadBody = Exclude<ToolAccessBody, { kind: "mcp" }> | McpRequestBody;

function readBody(gatewayBody: GatewayBody | undefined): ReadBody {
  const read = readGatewayBody(gatewayBody);
  if (read.kind === "absent") return { kind: "not-sent" };
  if (read.kind === "unsent")
    return { kind: read.declared ? "not-sent" : "missing" };
  return read.kind === "unreadable" ? read : readMcpRequestBody(read.text);
}

function withoutContent(value: unknown): unknown {
  return typeof value === "object" && value !== null ? {} : value;
}

// UNIT_BOUNDARY_DESCRIPTION: a call's arguments as the policy is sent them. An object, also one in a list, and a list in a list go without their content, since no rule reads it and a call can nest it deeper than the policy can be sent. A number too large for JavaScript has no JSON form, so it goes as a list of one item that equals no value.
function argumentsOf(args: unknown): ToolAccessCall["arguments"] {
  if (typeof args !== "object" || args === null || Array.isArray(args))
    return {};
  return Object.fromEntries(
    Object.entries(args).map(([name, value]) => {
      if (value === Infinity || value === -Infinity) return [name, [null]];
      return [
        name,
        Array.isArray(value)
          ? value.map(withoutContent)
          : withoutContent(value),
      ];
    }),
  );
}

function toolCallsOf(messages: readonly McpMessage[]) {
  return messages.flatMap((message) =>
    message.toolCall ? [{ ...message.toolCall, id: message.id }] : [],
  );
}

function methodsOf(messages: readonly McpMessage[]): string[] {
  return [...new Set(messages.flatMap(({ method }) => method ?? []))];
}

function policyBody(read: ReadBody): ToolAccessBody {
  if (read.kind !== "messages") return read;
  return {
    kind: "mcp",
    batch: read.batch,
    calls: toolCallsOf(read.messages).map((call) => ({
      tool: call.name,
      arguments: argumentsOf(call.arguments),
      ...(call.argumentsKey !== undefined && {
        argumentsKey: call.argumentsKey,
      }),
    })),
    methods: methodsOf(read.messages),
  };
}

function holds(agent: ToolAccessAgent, connectionId: string) {
  return agent.grants.some(({ connection }) => connection.id === connectionId);
}

function bad(what: string): never {
  throw new Error(`the tool-access policy ${what}`);
}

function loggedName(name: string): string {
  return name.slice(0, MAX_LOGGED_NAME);
}

// UNIT_BOUNDARY_DESCRIPTION: the tool access step of the ext_authz gate, which holds an Agent to the tool access of its grants of MCP Connections. The tool-access policy decides it from the Agent's grants as one read of the database gave them and the request: which grants limit the request on its TLS server name or its Host, the rule of each tool call (allow, ask or block, the strictest of those grants), a grant's channel limit, a method other than POST, a body the gateway did not send or that is not one strict JSON document whose tool calls have an object as their arguments, a call that names no tool, a batch that holds a call that asks, and a TLS request with no server name from a gateway that has not restarted onto the body check. The gate reads the grants and refuses a request that names a Connection the Agent holds no grant of. It sends a small body with its first question, which saves a second one. A larger one it reads and sends only when the policy asks for it, so a large request no grant limits is not parsed. It turns the decision into a pass, a refusal the agent can read with its log line, or a hold, which the gate files as a tool-call approval. A pass names the Connections whose grants gave the rules, so the gate checks them again before it releases the request. A request the policy cannot decide is refused, and logged as an error of the platform.
export function createToolAccessGate(deps: {
  connections: ToolAccessConnections;
  policy: ToolAccessPolicy;
}): ToolAccessGate {
  function refuse(
    input: ToolAccessGateInput,
    connectionId: string | null,
    reason: string,
    response: ToolAccessRefusal,
    detail: Record<string, unknown> = {},
    level: "warn" | "error" = "warn",
  ): ToolAccessGateOutcome & { kind: "refuse" } {
    securityLog(level, "egress.decision", {
      category: "egress",
      actor: input.identity.ownerSub,
      actorKind: "agent",
      surface: "ext-authz",
      agentId: input.identity.agentId,
      target: input.host,
      decision: "deny",
      ...(level === "error" ? { result: "failure" as const } : {}),
      reason,
      detail: {
        method: input.method,
        path: input.path.split("?")[0],
        basis: "tool-access",
        connectionId,
        status: response.status,
        via: input.via,
        ...detail,
      },
    });
    return { kind: "refuse", response };
  }

  function outcomeOf(
    input: ToolAccessGateInput,
    agent: ToolAccessAgent,
    read: ReadBody | undefined,
    decision: ToolAccessDecision,
  ): ToolAccessGateOutcome {
    const { messages, batch } =
      read?.kind === "messages" ? read : { messages: [], batch: false };
    const connectionOf = (id: string): ToolAccessConnection => {
      const { name, templateId } =
        agent.grants.find(({ connection }) => connection.id === id)
          ?.connection ?? bad("named a Connection the Agent does not hold");
      return { connectionId: id, connectionName: name, templateId };
    };
    const calls = toolCallsOf(messages);
    const toolAt = (i: number) =>
      calls[i]?.name ?? bad("named a call the request does not make");
    return match(decision)
      .returnType<ToolAccessGateOutcome>()
      .with({ outcome: "pass" }, ({ connections }) => {
        connections.forEach(connectionOf);
        return { kind: "pass", connectionIds: connections };
      })
      .with({ outcome: "read-body" }, () => bad("asked twice for the body"))
      .with({ outcome: "hold" }, ({ connection, host, call, by }) => ({
        kind: "hold",
        toolCall: {
          connection: connectionOf(connection),
          host,
          tool: toolAt(call),
          arguments: calls[call]!.arguments,
          id: calls[call]!.id,
          by,
        },
      }))
      .with({ outcome: "refuse" }, (refusing) => {
        const { refusal, connection, host, refused, by, spelled } = refusing;
        const limit = { ...connectionOf(connection), host };
        const ids = messages.flatMap((message) =>
          message.request && message.id !== undefined ? [message.id] : [],
        );
        const called = calls.map(({ name }) => name && loggedName(name));
        const deny = (
          response: ToolAccessRefusal,
          detail = {},
          reason: string = refusal,
        ) =>
          refuse(input, connection, `tool-access-${reason}`, response, detail);
        return match(refusal)
          .with("server-name-missing", "body-not-sent", () =>
            deny(bodyNotCheckedRefusal(limit)),
          )
          .with("body-missing", "body-unreadable", () =>
            deny(unreadableRequestRefusal(limit)),
          )
          .with("method", () => deny(methodRefusal(limit, input.method)))
          .with("channel-method", () => {
            const all = methodsOf(messages);
            const named = new Set(
              refused.map(
                (i) => all[i] ?? bad("named a method the request does not use"),
              ),
            );
            const methods = messages.flatMap(({ method }) =>
              method !== undefined && named.has(method) ? [method] : [],
            );
            return deny(
              channelLimitRefusal(limit, { refused: methods, ids, batch }),
              { basis: "channel-limit", methods },
              "channel-limit",
            );
          })
          .with("channel-call", () => {
            const tools = refused.map(toolAt);
            const logged = tools.slice(0, MAX_LOGGED_TOOLS).map(loggedName);
            return deny(
              channelLimitRefusal(limit, { refused: tools, ids, batch }),
              { basis: "channel-limit", tools: logged },
              "channel-limit",
            );
          })
          .with("blocked", () => {
            const tools = refused.map(toolAt);
            const read = by && [...new Set(by.map(({ key }) => key))];
            return deny(
              refusedToolCalls(limit, {
                refused: tools,
                ids,
                batch,
                ...(read && { by: read }),
                ...(spelled && { spelled }),
              }),
              {
                tools: tools.map(loggedName),
                ...(spelled && { spelled: spelled.kind }),
                ...(read && {
                  ruleArguments: read
                    .slice(0, MAX_LOGGED_TOOLS)
                    .map(loggedName),
                }),
              },
            );
          })
          .with("unnamed", () =>
            deny(unnamedToolCall(limit, { ids, batch }), { tools: called }),
          )
          .with("ask-batch", () =>
            deny(batchedToolCalls(limit, { ids }), { tools: called }),
          )
          .exhaustive();
      })
      .exhaustive();
  }

  async function check(
    input: ToolAccessGateInput,
  ): Promise<ToolAccessGateOutcome> {
    const agent = await deps.connections.forAgent(input.agentId);
    if (input.connectionId !== null && !holds(agent, input.connectionId))
      return refuse(
        input,
        input.connectionId,
        "tool-access-connection-unheld",
        unheldConnectionRefusal({ host: input.host }),
      );
    const request = {
      host: input.host,
      tlsHost: input.tlsHost,
      tls: input.tls,
      method: input.method,
      connection: input.connectionId,
    };
    const ask = (read: ReadBody | undefined) =>
      deps.policy.decide(
        {
          agent,
          request: read ? { ...request, body: policyBody(read) } : request,
        },
        { owner: input.identity.ownerSub, agent: input.agentId },
      );
    const large =
      input.body?.sent && input.body.bytes.length > UP_FRONT_BODY_BYTES;
    let read = large ? undefined : readBody(input.body);
    try {
      let decision = await ask(read);
      if (decision.outcome === "read-body" && !read) {
        read = readBody(input.body);
        decision = await ask(read);
      }
      return outcomeOf(input, agent, read, decision);
    } catch (error) {
      const { response } = refuse(
        input,
        input.connectionId,
        "tool-access-undecided",
        undecidedRequestRefusal({ host: input.host }),
        { error: error instanceof Error ? error.message : String(error) },
        "error",
      );
      throw new ToolAccessUndecided(response);
    }
  }

  return {
    async stillHeld({
      agentId,
      connectionIds,
      input,
      toolCallApproved = false,
    }) {
      if (connectionIds.length > 0) {
        const agent = await deps.connections.forAgent(agentId);
        if (!connectionIds.every((id) => holds(agent, id))) return false;
      }
      if (input) {
        const outcome = await check(input);
        if (outcome.kind === "refuse") return false;
        if (outcome.kind === "hold" && !toolCallApproved) return false;
      }
      return true;
    },
    check,
  };
}
