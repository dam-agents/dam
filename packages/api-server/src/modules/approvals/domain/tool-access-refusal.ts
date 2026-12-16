import { PLATFORM_REFUSAL_HEADER, UNKNOWN_OPERATION } from "api-server-api";
import type { JsonRpcId } from "./mcp-tool-calls.js";

export interface ToolAccessRefusal {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

export interface ToolAccessLimit {
  readonly host: string;
  readonly connectionName: string;
}

const REFUSAL = "connection-tool-access";
const TOOL_ACCESS_ERROR_CODE = -32003;
const MAX_SHOWN_NAME = 100;
const MAX_SHOWN_REASON = 400;
const MAX_SHOWN_TOOLS = 5;

function shown(name: string): string {
  const cleaned = name
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .slice(0, MAX_SHOWN_NAME);
  return cleaned === "" ? "no method" : cleaned;
}

function quoted(reason: string): string {
  const flat = reason.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  return flat.length > MAX_SHOWN_REASON
    ? `${flat.slice(0, MAX_SHOWN_REASON - 1)}…`
    : flat;
}

// UNIT_BOUNDARY_DESCRIPTION: a restrict of the company security policy, or of the agent's own policy, that refused a call, as a refusal names it: the policy's own sentence, the person the Agent acts for who does not meet it (null when nobody signed in is behind the call), and the roles any one of which they would need.
export interface RefusingCompanyRule {
  readonly text: string;
  readonly person: string | null;
  readonly roles: readonly string[];
}

function policyWhy(says: string, rule: RefusingCompanyRule): string {
  const roles = rule.roles.map(shown);
  const who =
    rule.person === null
      ? "nobody signed in is behind this call"
      : roles.length === 1
        ? `${shown(rule.person)} does not hold ${roles[0]!}`
        : `${shown(rule.person)} holds none of ${roles.join(", ")}`;
  return `${says} says: "${quoted(rule.text)}" and ${who}`;
}

// UNIT_BOUNDARY_DESCRIPTION: where the rule that refused a call came from, as a refusal names it: the Agent's description, with its own words, or a setting of the Connection's owner, which also covers a rule copied from the release before.
export interface RefusingRuleSource {
  readonly origin: "description" | "user" | "migrated";
  readonly reason: string | null;
}

function sourceOf(source: RefusingRuleSource): string {
  if (source.origin === "description" && source.reason)
    return ` Its rule comes from this agent's description, which says: "${quoted(source.reason)}".`;
  if (source.origin === "description")
    return " Its rule comes from this agent's description.";
  return " Its rule is a setting the Connection's owner chose for this agent.";
}

function limits(limit: ToolAccessLimit): string {
  return `the Connection "${limit.connectionName}" limits the tool calls of this agent`;
}

function wayOut(): string {
  return "Only the Connection's owner can change that, in this agent's tool access for the Connection, in the agent's Connections.";
}

function plain(status: number, body: string, headers = {}): ToolAccessRefusal {
  return {
    status,
    headers: {
      "content-type": "text/plain",
      [PLATFORM_REFUSAL_HEADER]: REFUSAL,
      ...headers,
    },
    body,
  };
}

function jsonRpcErrors(
  message: string,
  ids: readonly JsonRpcId[],
  batch: boolean,
): ToolAccessRefusal {
  const errorFor = (id: JsonRpcId) => ({
    jsonrpc: "2.0",
    id,
    error: { code: TOOL_ACCESS_ERROR_CODE, message },
  });
  const errors = (ids.length > 0 ? ids : [null]).map(errorFor);
  return {
    status: 200,
    headers: {
      "content-type": "application/json",
      [PLATFORM_REFUSAL_HEADER]: REFUSAL,
    },
    body: JSON.stringify(batch ? errors : errors[0]),
  };
}

// UNIT_BOUNDARY_DESCRIPTION: one tool a refusal names, with the operation of it that decided the refusal, when a rule of one operation did.
export interface RefusedTool {
  readonly tool: string;
  readonly operation?: string;
}

function toolList(refused: readonly string[]): string {
  return refused.map((name) => `"${shown(name)}"`).join(", ");
}

// UNIT_BOUNDARY_DESCRIPTION: a tool call as a refusal names it: the tool, or the operation of the tool that decided it ("the close operation of the tool "issue_write""), or "an unknown operation of the tool" for a shape of its arguments the platform does not know.
export function namedCall(call: RefusedTool): string {
  const tool = `the tool "${shown(call.tool)}"`;
  if (call.operation === undefined) return tool;
  if (call.operation === UNKNOWN_OPERATION)
    return `an unknown operation of ${tool}`;
  return `the ${shown(call.operation)} operation of ${tool}`;
}

function calledOf(call: RefusedTool): string {
  const tool = `"${shown(call.tool)}"`;
  if (call.operation === undefined) return "a call of it";
  if (call.operation === UNKNOWN_OPERATION)
    return `a call of ${tool} the platform cannot read`;
  return `a ${shown(call.operation)} of ${tool}`;
}

function refusedList(refused: readonly RefusedTool[]): string {
  if (refused.length === 1) return `${namedCall(refused[0]!)} is`;
  const named = refused.map((call) =>
    call.operation === undefined
      ? `"${shown(call.tool)}"`
      : `"${shown(call.tool)}" (${namedCall(call).replace(/ of the tool .*$/, "")})`,
  );
  return `the tools ${named.join(", ")} are`;
}

// UNIT_BOUNDARY_DESCRIPTION: the answer to a tool call of a tool that is blocked for this agent. It is a JSON-RPC error on a successful HTTP reply, one for each request of the body that has an id, and none for an answer the client sent to the server, so the MCP client hands the text to the agent as the tool's error and the session goes on. The text says that the platform's gateway refused the call, not the server, names the tool and the Connection, says the tool is blocked for this agent, and says who can allow it and where. A tool refused by a rule of one of its operations is named by that operation ("the close operation of the tool "issue_write""). A tool whose Ask once rule remembers a deny says it was denied before, and when, and that Ask again asks anew. Otherwise a refusal of one tool names its rule's source: a rule from the Agent's description quotes the description's words, and any other rule of the grant says it is the Connection's owner's setting. A call a restrict of the company security policy refused quotes the policy's sentence and names the person who does not meet it, or says nobody signed in is behind the call, and says only an Operator changes the policy; one a restrict of the agent's own policy refused quotes it as "the agent's policy says: …" the same way, and says only the agent's owner changes it.
export function refusedToolCalls(
  limit: ToolAccessLimit,
  input: {
    refused: readonly RefusedTool[];
    ids: readonly JsonRpcId[];
    batch: boolean;
    deniedBefore?: { answeredAt: string };
    setFrom?: RefusingRuleSource;
    company?: RefusingCompanyRule;
    agentPolicy?: RefusingCompanyRule;
  },
): ToolAccessRefusal {
  const unsent = input.batch ? " No request of this batch was sent." : "";
  if (input.company) {
    const message = `Refused by the platform's egress gateway, not by ${limit.host}: ${refusedList(input.refused)} blocked for this agent on the Connection "${limit.connectionName}", because ${policyWhy("the company security policy", input.company)}, so the call was not made.${unsent} The company security policy applies to every agent it is turned on for; only an Operator can change it, on the Operator page, and who holds a role is set in the install's sign-in.`;
    return jsonRpcErrors(message, input.ids, input.batch);
  }
  if (input.agentPolicy) {
    const message = `Refused by the platform's egress gateway, not by ${limit.host}: ${refusedList(input.refused)} blocked for this agent on the Connection "${limit.connectionName}", because ${policyWhy("the agent's policy", input.agentPolicy)}, so the call was not made.${unsent} The agent's policy applies to this agent alone; only its owner can change it, in the agent's General settings, and who holds a role is set in the install's sign-in.`;
    return jsonRpcErrors(message, input.ids, input.batch);
  }
  const tools = refusedList(input.refused);
  const [only] = input.refused;
  const one = only !== undefined && input.refused.length === 1;
  const before =
    input.deniedBefore && one
      ? `: ${calledOf(only)} was denied before, at ${input.deniedBefore.answeredAt}, and its rule is Ask once, which remembers that answer until someone chooses Ask again`
      : "";
  const source =
    input.setFrom && one && !input.deniedBefore ? sourceOf(input.setFrom) : "";
  const message = `Refused by the platform's egress gateway, not by ${limit.host}: ${tools} blocked for this agent on the Connection "${limit.connectionName}"${before}, so the call was not made.${source}${unsent} ${wayOut()}`;
  return jsonRpcErrors(message, input.ids, input.batch);
}

// UNIT_BOUNDARY_DESCRIPTION: the answer to a tool call that carries data a rule of the company security policy says may not go where the call goes. It quotes the policy's own sentences and says, in plain words, what data the call carries, names the tool and the Connection, and says only an Operator changes the policy. It answers every request of the body, in the same shape as a refusal of a blocked tool, since no part of a refused body is sent.
export function dataRefusedToolCall(
  limit: ToolAccessLimit,
  input: {
    refused: RefusedTool;
    policy: readonly string[];
    carries: string;
    ids: readonly JsonRpcId[];
    batch: boolean;
  },
): ToolAccessRefusal {
  const unsent = input.batch ? " No request of this batch was sent." : "";
  const sentences = input.policy.map((text) => `"${quoted(text)}"`);
  const says = sentences.length > 0 ? sentences.join(" and ") : '""';
  const message = `Refused by the platform's egress gateway, not by ${limit.host}: this call of ${namedCall(input.refused)} on the Connection "${limit.connectionName}" was not made, because the company security policy says: ${says} and this call carries ${quoted(input.carries)}.${unsent} The company security policy applies to every agent; only an Operator can change it, on the Operator page.`;
  return jsonRpcErrors(message, input.ids, input.batch);
}

// UNIT_BOUNDARY_DESCRIPTION: the answer to a tool call whose data could not be checked against the company security policy just now: the check gave no verdict in time, could not be reached, or answered something that is not a verdict. Nothing is sent, so the gate fails closed, and the text asks for a retry. It answers every request of the body, in the same shape as a refusal of a blocked tool.
export function dataUncheckedToolCalls(
  limit: ToolAccessLimit,
  input: { ids: readonly JsonRpcId[]; batch: boolean },
): ToolAccessRefusal {
  const unsent = input.batch ? " No request of this batch was sent." : "";
  const message = `Refused by the platform's egress gateway, not by ${limit.host}: the data this call carries on the Connection "${limit.connectionName}" could not be checked against the company security policy just now, so the call was not made.${unsent} Retry in a few seconds.`;
  return jsonRpcErrors(message, input.ids, input.batch);
}

// UNIT_BOUNDARY_DESCRIPTION: the answer to a tool call whose data is larger than the data check reads, as the check says in its undecided answer. The same call is refused again, so the text asks for no retry and says a smaller call can pass. It answers every request of the body, in the same shape as a refusal of a blocked tool.
export function dataTooLargeToCheck(
  limit: ToolAccessLimit,
  input: { ids: readonly JsonRpcId[]; batch: boolean },
): ToolAccessRefusal {
  const unsent = input.batch ? " No request of this batch was sent." : "";
  const message = `Refused by the platform's egress gateway, not by ${limit.host}: the data this call carries on the Connection "${limit.connectionName}" is larger than can be checked against the company security policy, so the call was not made.${unsent} Send the data in smaller calls.`;
  return jsonRpcErrors(message, input.ids, input.batch);
}

// UNIT_BOUNDARY_DESCRIPTION: the answer to a request that carries more tool calls than the data check reads for one request. The check reads one call at a time for every Agent, so the gate refuses the whole body before it asks about any call. The text says how many calls the request carries and how many one request may carry, and asks for no retry, since the same request is refused again. It answers every request of the body, in the same shape as a refusal of a blocked tool.
export function dataTooManyCalls(
  limit: ToolAccessLimit,
  input: {
    calls: number;
    max: number;
    ids: readonly JsonRpcId[];
    batch: boolean;
  },
): ToolAccessRefusal {
  const message = `Refused by the platform's egress gateway, not by ${limit.host}: this request carries ${input.calls} tool calls on the Connection "${limit.connectionName}", and the data of at most ${input.max} is checked for one request, so no request of this batch was sent. Send at most ${input.max} tool calls in one request.`;
  return jsonRpcErrors(message, input.ids, input.batch);
}

// UNIT_BOUNDARY_DESCRIPTION: the answer to a request of a grant that its owner limited to some Slack channels. A tool call that is not a read of one of those channels, and any JSON-RPC method the limit does not send, is refused under the limit: the text says the platform's gateway refused it, names the Connection, says that only the channels its owner picked are readable, names at most five refused tools or methods and then how many more there are, and says who can change the channels and where.
export function channelLimitRefusal(
  limit: ToolAccessLimit,
  input: {
    refused: readonly string[];
    ids: readonly JsonRpcId[];
    batch: boolean;
  },
): ToolAccessRefusal {
  const atMost = input.refused.slice(0, MAX_SHOWN_TOOLS);
  const more = input.refused.length - atMost.length;
  const named = `${toolList(atMost)}${more > 0 ? ` and ${more} more` : ""}`;
  const refused =
    input.refused.length === 1
      ? `"${shown(input.refused[0]!)}" is`
      : `${named} are`;
  const unsent = input.batch
    ? " No request of this batch was sent."
    : " So it was not sent.";
  const message = `Refused by the platform's egress gateway, not by ${limit.host}: the Connection "${limit.connectionName}" lets this agent read only the Slack channels its owner picked, and ${refused} not a read of one of those channels.${unsent} Only the owner can change the channels, signed in, in this agent's Connections.`;
  return jsonRpcErrors(message, input.ids, input.batch);
}

// UNIT_BOUNDARY_DESCRIPTION: the answer to a tool call of an Agent with Sentry on that reaches a grant its owner limited to some channels, where the tool-access policy, which decides every call of such an Agent, cannot place that grant. The call is refused whatever the grant's own rule says: the text says the platform's gateway refused it, names the Connection, says it is limited to some channels and that the policy cannot place it, names at most five refused tools and then how many more there are, and says who can change the grant and where.
export function unplacedGrantRefusal(
  limit: ToolAccessLimit,
  input: {
    refused: readonly string[];
    ids: readonly JsonRpcId[];
    batch: boolean;
  },
): ToolAccessRefusal {
  const atMost = input.refused.slice(0, MAX_SHOWN_TOOLS);
  const more = input.refused.length - atMost.length;
  const named = `${toolList(atMost)}${more > 0 ? ` and ${more} more` : ""}`;
  const refused =
    input.refused.length === 1
      ? `the call of "${shown(input.refused[0]!)}" was`
      : `the calls of ${named} were`;
  const unsent = input.batch ? " No request of this batch was sent." : "";
  const message = `Refused by the platform's egress gateway, not by ${limit.host}: the Connection "${limit.connectionName}" is limited to the channels its owner picked, and the tool access of an agent with Sentry is decided by the policy, which cannot place this Connection's grant, so ${refused} not made.${unsent} Only the owner can change the grant, signed in, in this agent's Connections.`;
  return jsonRpcErrors(message, input.ids, input.batch);
}

function operationsOf(call: {
  tool: string;
  operations: readonly string[];
}): string {
  if (call.operations.length === 1)
    return namedCall({ tool: call.tool, operation: call.operations[0]! });
  const words = call.operations.map((operation) =>
    operation === UNKNOWN_OPERATION ? "an unknown one" : shown(operation),
  );
  return `the ${words.slice(0, -1).join(", ")} and ${words.at(-1)!} operations of the tool "${shown(call.tool)}"`;
}

// UNIT_BOUNDARY_DESCRIPTION: the answer to a read of a picked channel on a channel-limited grant that the tool-access policy cannot see on this host, when the grant has rules for single operations of the tool. Only the policy reads those rules, so the call is refused rather than decided without them. The text says the platform's gateway refused it, names the Connection and the tool, says why, and says what the owner can change.
export function unreadOperationRulesRefusal(
  limit: ToolAccessLimit,
  input: {
    refused: readonly string[];
    ids: readonly JsonRpcId[];
    batch: boolean;
  },
): ToolAccessRefusal {
  const atMost = input.refused.slice(0, MAX_SHOWN_TOOLS);
  const more = input.refused.length - atMost.length;
  const tools =
    input.refused.length === 1
      ? `the tool "${shown(input.refused[0]!)}"`
      : `the tools ${toolList(atMost)}${more > 0 ? ` and ${more} more` : ""}`;
  const unsent = input.batch
    ? " No request of this batch was sent."
    : " So it was not sent.";
  const message = `Refused by the platform's egress gateway, not by ${limit.host}: the Connection "${limit.connectionName}" is limited to some Slack channels and has rules for single operations of ${tools}, and the gateway cannot apply such rules to it on this host.${unsent} The owner can set one rule for the whole tool instead, signed in, in this agent's Connections.`;
  return jsonRpcErrors(message, input.ids, input.batch);
}

// UNIT_BOUNDARY_DESCRIPTION: the answer to a tool call whose tool access the gateway could not decide: the policy that decides it could not be reached, gave no decision, or decided from rules older than the last change. Nothing is sent, so the gate fails closed, and since the policy is filled again within seconds the text asks for a retry. A call of one or more operations of a tool names them. It answers every request of the body, in the same shape as a refusal of a blocked tool.
export function undecidedToolCalls(
  limit: ToolAccessLimit,
  input: {
    ids: readonly JsonRpcId[];
    batch: boolean;
    call?: { tool: string; operations: readonly string[] };
  },
): ToolAccessRefusal {
  const unsent = input.batch ? " No request of this batch was sent." : "";
  const what =
    input.call && input.call.operations.length > 0
      ? `the tool access of ${operationsOf(input.call)}`
      : "this call's tool access";
  const message = `Refused by the platform's egress gateway, not by ${limit.host}: ${limits(limit)}, and the gateway could not decide ${what} just now, so the call was not made.${unsent} Retry in a few seconds.`;
  return jsonRpcErrors(message, input.ids, input.batch);
}

// UNIT_BOUNDARY_DESCRIPTION: the answer to a batch that holds a call of a tool that needs approval for this agent. The gateway holds one call at a time, as one approval, so it sends no part of the batch and asks the agent to send each call in a request of its own. It answers every request of the batch, in the same shape as a refusal of a blocked tool.
export function batchedToolCalls(
  limit: ToolAccessLimit,
  input: { ids: readonly JsonRpcId[] },
): ToolAccessRefusal {
  const message = `Refused by the platform's egress gateway, not by ${limit.host}: a tool call in this batch needs approval for this agent on the Connection "${limit.connectionName}", and the gateway asks for approval of one call at a time, so no request of this batch was sent. Send each tools/call in a request of its own.`;
  return jsonRpcErrors(message, input.ids, true);
}

// UNIT_BOUNDARY_DESCRIPTION: the answer to a tool call that needs approval on two hosts at once, the TLS server name's and the Host header's, for an agent with Sentry on: one approval answers one Connection's ask, so the call is not held and not sent.
export function twoHostsAsk(
  first: ToolAccessLimit,
  second: ToolAccessLimit,
  input: { tool: string; id: JsonRpcId | undefined },
): ToolAccessRefusal {
  const message = `Refused by the platform's egress gateway, not by ${first.host}: the call of "${shown(input.tool)}" names two hosts, ${first.host} and ${second.host}, and needs approval for this agent on the Connection "${first.connectionName}" and on the Connection "${second.connectionName}". One approval answers one Connection, so the call was not sent. Send it with the same host as its server name and its Host header.`;
  return jsonRpcErrors(
    message,
    input.id === undefined ? [] : [input.id],
    false,
  );
}

// UNIT_BOUNDARY_DESCRIPTION: the answer to a tool call that names no tool, on a Connection that limits the tool calls of this agent: the gateway cannot tell the tool's rule, and nobody could tell what they approve, so it is not held and not sent.
export function unnamedToolCall(
  limit: ToolAccessLimit,
  input: { ids: readonly JsonRpcId[]; batch: boolean },
): ToolAccessRefusal {
  const message = `Refused by the platform's egress gateway, not by ${limit.host}: ${limits(limit)}, and this call names no tool, so it was not sent.`;
  return jsonRpcErrors(message, input.ids, input.batch);
}

export type HeldToolCallEnd =
  "unattended" | "denied" | "expired" | "used-up" | "released";

function holdWindow(seconds: number): string {
  if (seconds % 60 !== 0) return `${seconds} seconds`;
  const minutes = seconds / 60;
  return minutes === 1 ? "1 minute" : `${minutes} minutes`;
}

// UNIT_BOUNDARY_DESCRIPTION: the answer to a held tool call that will not be made: nobody attends the run to approve it now, the owner denied it, nobody answered within the hold window, the owner approved it once and the same call, sent again, used that approval first, or the person who asked in Slack chose not to wait. A call held for a rule of one operation names the operation beside the tool. It is a JSON-RPC error for the call's id on a successful HTTP reply, so the agent reads why and its session goes on.
export function heldToolCallRefusal(
  limit: ToolAccessLimit,
  call: { tool: string; operation?: string; id: JsonRpcId | undefined },
  end: HeldToolCallEnd,
  holdSeconds: number,
): ToolAccessRefusal {
  const tool =
    call.operation === undefined
      ? `"${shown(call.tool)}"`
      : `"${shown(call.tool)}" (${namedCall({ tool: call.tool, operation: call.operation }).replace(/ of the tool .*$/, "")})`;
  const gateway = `Refused by the platform's egress gateway, not by ${limit.host}:`;
  const message = {
    unattended: `${gateway} a call of ${tool} on the Connection "${limit.connectionName}" needs approval for this agent, and nobody is in the app to approve the call now, so it was not made. The owner was asked to approve it in the app.`,
    denied: `${gateway} the owner denied this call of ${tool} on the Connection "${limit.connectionName}", so it was not made.`,
    expired: `${gateway} a call of ${tool} on the Connection "${limit.connectionName}" needs approval for this agent, and nobody answered within ${holdWindow(holdSeconds)}, so the call was not made.`,
    "used-up": `${gateway} the owner approved one call of ${tool} on the Connection "${limit.connectionName}", and the same call, sent again, was made with that approval, so this one was not made.`,
    released: `${gateway} the person who asked chose in Slack not to wait for the owner's answer about a call of ${tool} on the Connection "${limit.connectionName}", so it was not made. It was not denied: it still waits for the agent's owner, and the person who asked can ask again once the owner allows it.`,
  }[end];
  return jsonRpcErrors(message, call.id === undefined ? [] : [call.id], false);
}

// UNIT_BOUNDARY_DESCRIPTION: the answer to a request that names a Connection this Agent holds no grant of, which is what the requests of a gateway that has not reloaded a removed grant's credential look like. No grant holds the call, so it is not sent.
export function unheldConnectionRefusal(input: {
  host: string;
}): ToolAccessRefusal {
  return plain(
    503,
    `Refused by the platform's egress gateway, not by ${input.host}: this request names a Connection this agent does not hold a grant of, so the gateway did not send it. If the Connection was just removed, retry in a few seconds.`,
    { "retry-after": "5" },
  );
}

// UNIT_BOUNDARY_DESCRIPTION: the answer to a request of a limited Connection whose body the gateway did not send with the check. That happens only while the gateway restarts onto a Secret that asks for the body, so the answer asks for a retry.
export function bodyNotCheckedRefusal(
  limit: ToolAccessLimit,
): ToolAccessRefusal {
  return plain(
    503,
    `The platform's egress gateway is restarting to check the requests of the Connection "${limit.connectionName}", which limits the tool calls of this agent, so it could not check this request to ${limit.host}. Retry in a few seconds.`,
    { "retry-after": "5" },
  );
}

// UNIT_BOUNDARY_DESCRIPTION: the answer to a request of a limited Connection whose body is not one strict JSON document: the gateway cannot tell which tool it calls, so it is refused rather than passed.
export function unreadableRequestRefusal(
  limit: ToolAccessLimit,
): ToolAccessRefusal {
  return plain(
    400,
    `Refused by the platform's egress gateway, not by ${limit.host}: ${limits(limit)}, and the gateway reads its requests only as one plain JSON document in UTF-8, with no repeated key and no compression. ${wayOut()}`,
  );
}

// UNIT_BOUNDARY_DESCRIPTION: the answer to a request of a limited Connection that uses a method an MCP client does not need, such as PUT or PATCH. The gateway reads tool calls only in a POST, so it refuses a method that could change something another way.
export function methodRefusal(
  limit: ToolAccessLimit,
  method: string,
): ToolAccessRefusal {
  return plain(
    403,
    `Refused by the platform's egress gateway, not by ${limit.host}: ${limits(limit)}, so a ${shown(method)} request is not sent. ${wayOut()}`,
  );
}
