import { PLATFORM_REFUSAL_HEADER } from "api-server-api";
import { match } from "ts-pattern";
import type { JsonRpcId } from "./mcp-tool-calls.js";
import type { ToolAccessSpelling } from "./tool-access-policy.js";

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
const MAX_SHOWN_TOOLS = 5;

function shown(name: string): string {
  const cleaned = name
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .slice(0, MAX_SHOWN_NAME);
  return cleaned === "" ? "no method" : cleaned;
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

function toolList(refused: readonly string[]): string {
  return refused.map((name) => `"${shown(name)}"`).join(", ");
}

function firstOf(names: readonly string[]): string {
  const more = names.length - MAX_SHOWN_TOOLS;
  return `${toolList(names.slice(0, MAX_SHOWN_TOOLS))}${more > 0 ? ` and ${more} more` : ""}`;
}

// UNIT_BOUNDARY_DESCRIPTION: the answer to a tool call of a tool that is blocked for this agent. It is a JSON-RPC error on a successful HTTP reply, one for each request of the body that has an id, and none for an answer the client sent to the server, so the MCP client hands the text to the agent as the tool's error and the session goes on. The text says that the platform's gateway refused the call, not the server, names the tool and the Connection, says the tool is blocked for this agent, and says who can allow it and where. When the owner's rule for some calls of the first refused tool refused it (`by`), the text says so and names the arguments that rule reads, at most five and then how many more there are, never a value. When the first refused call was blocked for how it is spelled (`spelled`), the text says the call was not made, why, how to send it again, and that the call sent again is still decided by the owner's rules, and names no way to the owner, who cannot change the spelling.
export function refusedToolCalls(
  limit: ToolAccessLimit,
  input: {
    refused: readonly string[];
    ids: readonly JsonRpcId[];
    batch: boolean;
    by?: readonly string[];
    spelled?: ToolAccessSpelling;
  },
): ToolAccessRefusal {
  const unsent = input.batch ? " No request of this batch was sent." : "";
  if (input.spelled) {
    const calls =
      input.refused.length === 1
        ? `the call of the tool ${toolList(input.refused)} was not made, because it`
        : `calls of the tools ${toolList(input.refused)} were not made, because the first`;
    const still =
      "The call sent again is still decided by the owner's rules for this tool.";
    const why = match(input.spelled)
      .with(
        { kind: "arguments" },
        () =>
          'sends its arguments under a key other than "arguments", which a server may not read. Send them under "arguments".',
      )
      .with(
        { kind: "twice" },
        ({ names }) =>
          `names the ${names.length === 1 ? "argument" : "arguments"} ${firstOf(names)} more than once, in spellings a server may read as one. Send each argument once, as the tool names it.`,
      )
      .exhaustive();
    return jsonRpcErrors(
      `Refused by the platform's egress gateway, not by ${limit.host}: ${calls} ${why} ${still}${unsent}`,
      input.ids,
      input.batch,
    );
  }
  const tools =
    input.refused.length === 1
      ? `the tool ${toolList(input.refused)} is`
      : `calls of the tools ${toolList(input.refused)} are`;
  const because =
    input.by === undefined
      ? ""
      : input.refused.length === 1
        ? ` for a call with these arguments (its owner's rule reads ${firstOf(input.by)})`
        : ` (the first by its owner's rule for some calls, which reads ${firstOf(input.by)})`;
  const message = `Refused by the platform's egress gateway, not by ${limit.host}: ${tools} blocked for this agent on the Connection "${limit.connectionName}"${because}, so the call was not made.${unsent} ${wayOut()}`;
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
  const refused =
    input.refused.length === 1
      ? `"${shown(input.refused[0]!)}" is`
      : `${firstOf(input.refused)} are`;
  const unsent = input.batch
    ? " No request of this batch was sent."
    : " So it was not sent.";
  const message = `Refused by the platform's egress gateway, not by ${limit.host}: the Connection "${limit.connectionName}" lets this agent read only the Slack channels its owner picked, and ${refused} not a read of one of those channels.${unsent} Only the owner can change the channels, signed in, in this agent's Connections.`;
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

// UNIT_BOUNDARY_DESCRIPTION: the answer to a held tool call that will not be made: nobody attends the run to approve it now, the owner denied it, nobody answered within the hold window, the owner approved it once and the same call, sent again, used that approval first, or the person who asked in Slack chose not to wait. It is a JSON-RPC error for the call's id on a successful HTTP reply, so the agent reads why and its session goes on.
export function heldToolCallRefusal(
  limit: ToolAccessLimit,
  call: { tool: string; id: JsonRpcId | undefined },
  end: HeldToolCallEnd,
  holdSeconds: number,
): ToolAccessRefusal {
  const tool = `"${shown(call.tool)}"`;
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

// UNIT_BOUNDARY_DESCRIPTION: the answer to a request the tool access of this agent's Connections could not be decided for. The cause is in the platform, not in the request, so it tells the agent nothing to change.
export function undecidedRequestRefusal(input: {
  host: string;
}): ToolAccessRefusal {
  return plain(
    403,
    `Refused by the platform's egress gateway, not by ${input.host}: the gateway could not decide this request against the tool access of this agent's Connections, so it did not send it.`,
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

// UNIT_BOUNDARY_DESCRIPTION: the answer to a request of a limited Connection whose body is not one strict JSON document, or whose tool call has arguments that are no object: the gateway cannot tell which tool it calls or with what, so it is refused rather than passed.
export function unreadableRequestRefusal(
  limit: ToolAccessLimit,
): ToolAccessRefusal {
  return plain(
    400,
    `Refused by the platform's egress gateway, not by ${limit.host}: ${limits(limit)}, and the gateway reads its requests only as one plain JSON document in UTF-8, with no repeated key and no compression, and a tool's arguments only as an object. ${wayOut()}`,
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
