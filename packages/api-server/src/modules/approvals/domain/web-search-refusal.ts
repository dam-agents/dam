import {
  PLATFORM_OUTBOUND_MCP_SERVER,
  PLATFORM_REFUSAL_HEADER,
  type SensitiveDataKind,
  sensitiveKindsPhrase,
} from "api-server-api";
import type { ModelEndpoint } from "./web-search-request.js";

export interface WebSearchRefusal {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

const MESSAGE_ID = "msg_platform_web_search_refused";
const TOOL_USE_ID = "srvtoolu_platform_web_search_refused";

// UNIT_BOUNDARY_DESCRIPTION: why a web search was refused, in the words the agent reads in the failed search's text and its owner reads in the log. `denied` is the owner's answer to this one search, and its text says that search is not turned off, so the agent does not tell its owner to turn it on, `rule` the agent's remembered web search rule, `unattended` a scheduled or channel run nobody can answer from, `expired` a hold nobody answered in time, `child` a sub-agent whose own network allows only what is listed for it, `released` a Slack turn whose person chose not to wait for the owner, `used-up` a search that waited on an approve once it did not get, `unheld` a search that names a Connection the Agent holds no grant of, `sensitive` a query that looks like it holds personal data or a secret in a run nobody can answer from or from a sub-agent that cannot ask, whose text names the kinds found and never the data, `unchecked` a query the platform could not check, and `too-long` a query longer than the check reads.
export type WebSearchRefusalReason =
  | "denied"
  | "rule"
  | "unattended"
  | "expired"
  | "child"
  | "released"
  | "used-up"
  | "unheld"
  | "sensitive"
  | "unchecked"
  | "too-long";

const STILL_ON =
  "Web search is not turned off for this agent: a later search is asked about again.";

function whyRefused(
  reason: WebSearchRefusalReason,
  flagged: readonly SensitiveDataKind[],
): string {
  return {
    denied: `The agent's owner denied this one search. ${STILL_ON}`,
    rule: "The agent's web search rule denies every search. The agent's owner can change this under Web search in the agent's Network settings.",
    unattended:
      "Web search needs the owner's approval, and nobody can give one in a scheduled or channel run. To let this agent search in such runs, the owner chooses Always allow under Web search in the agent's Network settings.",
    expired: `Nobody answered the approval for this search in time. ${STILL_ON}`,
    child:
      "This sub-agent's network allows only what is listed for it, and web search is not. The agent's owner can change this under Web search in the agent's Network settings.",
    released:
      "The person who asked chose in Slack not to wait for the owner's answer. The search was not denied: it still waits for the agent's owner, and the person who asked can ask again once the owner allows it.",
    "used-up":
      "The owner allowed one search, and this search did not get that answer, so it did not run. Web search is not turned off for this agent.",
    unheld:
      "This search names a Connection the agent holds no grant of any more, so it did not run. If the Connection was just removed, retry in a few seconds.",
    sensitive: `The query of this search looks like it holds ${sensitiveKindsPhrase(flagged)}. Such a search needs the owner's approval each time, whatever the agent's web search rule says, and nobody can give one in this run. If the search does not need that data, search again without it.`,
    unchecked:
      "The platform could not check the query of this search for personal data and secrets, so it did not run. Retry in a moment.",
    "too-long":
      "The query of this search is too long for the platform to check for personal data and secrets, so it did not run. Search again with a query of a few words.",
  }[reason];
}

const FIND_ANOTHER_WAY =
  "Find the information another way, for example by fetching a page you know.";

export function webSearchRefusalText(
  reason: WebSearchRefusalReason,
  flagged: readonly SensitiveDataKind[] = [],
): string {
  const lead =
    "The web search was refused by the platform's egress gateway, not by the search provider.";
  return `${lead} ${whyRefused(reason, flagged)} ${FIND_ANOTHER_WAY}`;
}

// UNIT_BOUNDARY_DESCRIPTION: what a native web search is answered with on an install with a search key, where an agent with web search control on searches only through the platform's own tool. It names the tool, so an agent whose harness still has a built-in search, as one on an older image has, moves to the tool on its own.
export function platformToolRefusalText(): string {
  return `The web search was refused by the platform's egress gateway, not by the search provider. This agent searches the web through the platform's own search tool: \`web_search\` of the \`${PLATFORM_OUTBOUND_MCP_SERVER}\` MCP server. Run this search with that tool; it asks the agent's owner when an approval is needed.`;
}

// UNIT_BOUNDARY_DESCRIPTION: what the platform's own search tool tells the agent when its search is refused: the same reason a refused Messages search gives, without the gateway, which a tool call never passes.
export function platformSearchRefusalText(
  reason: WebSearchRefusalReason,
  flagged: readonly SensitiveDataKind[] = [],
): string {
  const lead = "The platform refused this web search, and it did not run.";
  return `${lead} ${whyRefused(reason, flagged)} ${FIND_ANOTHER_WAY}`;
}

function messageBody(model: string, query: string | null, text: string) {
  return {
    id: MESSAGE_ID,
    type: "message",
    role: "assistant",
    model,
    content: [
      {
        type: "server_tool_use",
        id: TOOL_USE_ID,
        name: "web_search",
        input: { query: query ?? "" },
      },
      {
        type: "web_search_tool_result",
        tool_use_id: TOOL_USE_ID,
        content: {
          type: "web_search_tool_result_error",
          error_code: "unavailable",
        },
      },
      { type: "text", text },
    ],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: {
      input_tokens: 0,
      output_tokens: 0,
      server_tool_use: { web_search_requests: 0 },
    },
  };
}

function event(name: string, data: unknown): string {
  return `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
}

function eventStream(model: string, query: string | null, text: string) {
  const message = messageBody(model, query, text);
  const [toolUse, result] = message.content;
  return [
    event("message_start", {
      type: "message_start",
      message: {
        ...message,
        content: [],
        stop_reason: null,
        usage: { input_tokens: 0, output_tokens: 0 },
      },
    }),
    event("content_block_start", {
      type: "content_block_start",
      index: 0,
      content_block: { ...toolUse, input: {} },
    }),
    event("content_block_delta", {
      type: "content_block_delta",
      index: 0,
      delta: {
        type: "input_json_delta",
        partial_json: JSON.stringify({ query: query ?? "" }),
      },
    }),
    event("content_block_stop", { type: "content_block_stop", index: 0 }),
    event("content_block_start", {
      type: "content_block_start",
      index: 1,
      content_block: result,
    }),
    event("content_block_stop", { type: "content_block_stop", index: 1 }),
    event("content_block_start", {
      type: "content_block_start",
      index: 2,
      content_block: { type: "text", text: "" },
    }),
    event("content_block_delta", {
      type: "content_block_delta",
      index: 2,
      delta: { type: "text_delta", text },
    }),
    event("content_block_stop", { type: "content_block_stop", index: 2 }),
    event("message_delta", {
      type: "message_delta",
      delta: { stop_reason: "end_turn", stop_sequence: null },
      usage: { output_tokens: 0, server_tool_use: { web_search_requests: 0 } },
    }),
    event("message_stop", { type: "message_stop" }),
  ].join("");
}

// UNIT_BOUNDARY_DESCRIPTION: the answer to a refused web search. On the endpoint that creates a message it is a successful reply in the Messages API's own shape whose search failed as unavailable, streamed when the call streams, so the agent reads a failed search and keeps working; a refused model call would end its session. Any other endpoint gets a plain 403 that names the gateway.
export function refusedWebSearch(input: {
  endpoint: ModelEndpoint;
  stream: boolean;
  model: string;
  query: string | null;
  reason: WebSearchRefusalReason | "platform-tool";
  flagged?: readonly SensitiveDataKind[];
}): WebSearchRefusal {
  const text =
    input.reason === "platform-tool"
      ? platformToolRefusalText()
      : webSearchRefusalText(input.reason, input.flagged);
  if (input.endpoint !== "messages")
    return {
      status: 403,
      headers: {
        "content-type": "text/plain",
        [PLATFORM_REFUSAL_HEADER]: "web-search",
      },
      body: text,
    };
  return input.stream
    ? {
        status: 200,
        headers: {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
          [PLATFORM_REFUSAL_HEADER]: "web-search",
        },
        body: eventStream(input.model, input.query, text),
      }
    : {
        status: 200,
        headers: {
          "content-type": "application/json",
          [PLATFORM_REFUSAL_HEADER]: "web-search",
        },
        body: JSON.stringify(messageBody(input.model, input.query, text)),
      };
}

// UNIT_BOUNDARY_DESCRIPTION: the answer to a model call whose body the gateway did not send with the check while web search control is on, which happens only while the agent's gateway restarts onto the setting. A retry reaches the restarted gateway, so the answer asks for one.
export function bodyNotReadRefusal(): WebSearchRefusal {
  return {
    status: 503,
    headers: {
      "content-type": "text/plain",
      "retry-after": "5",
      [PLATFORM_REFUSAL_HEADER]: "web-search",
    },
    body: "The platform's egress gateway is restarting to apply web search control, so it could not check this model request. Retry in a few seconds.",
  };
}

// UNIT_BOUNDARY_DESCRIPTION: the answer to a call of the Messages, Responses or Chat Completions API whose body is not one strict JSON document: the gateway cannot tell whether it declares web search, and a provider might read it another way, so it is refused rather than passed.
export function unreadableBodyRefusal(): WebSearchRefusal {
  return {
    status: 400,
    headers: {
      "content-type": "text/plain",
      "x-should-retry": "false",
      [PLATFORM_REFUSAL_HEADER]: "web-search",
    },
    body: "The platform's egress gateway refused this model request, not the provider: web search control is on for this agent, and the gateway reads a model request only as one plain JSON document in UTF-8, with no repeated key and no compression.",
  };
}

// UNIT_BOUNDARY_DESCRIPTION: the answer to a model call that asks the provider for a web search in a shape the gateway cannot hold, while web search control is on: the Responses API's hosted search tool or the Chat Completions search options. The provider would run that search inside its reply, with a query nobody saw, so the whole call is refused, whatever the agent's web search rule says. The text names the two ways out, because a harness that declares the tool in every call, as Codex does, fails every turn until one is taken. The status is one a harness does not retry.
export function providerSearchRefusal(): WebSearchRefusal {
  return {
    status: 400,
    headers: {
      "content-type": "text/plain",
      "x-should-retry": "false",
      [PLATFORM_REFUSAL_HEADER]: "web-search",
    },
    body: "The platform's egress gateway refused this model request, not the provider: web search control is on for this agent, and the request asks the model provider to run a web search (a `web_search` tool or `web_search_options`). The platform cannot hold such a search for the owner's approval. Turn the harness's built-in web search off (in Codex, `web_search = \"disabled\"`), or the agent's owner turns Web search control off in the agent's Network settings.",
  };
}

// UNIT_BOUNDARY_DESCRIPTION: the answer to a call that creates a batch from an uploaded file while web search control is on. The batch's requests are lines of that file, which passed the gateway as an upload the gate does not read, so a search in them could not be seen; the batch is refused rather than run unchecked.
export function fileBatchRefusal(): WebSearchRefusal {
  return {
    status: 400,
    headers: {
      "content-type": "text/plain",
      "x-should-retry": "false",
      [PLATFORM_REFUSAL_HEADER]: "web-search",
    },
    body: "The platform's egress gateway refused this batch, not the provider: web search control is on for this agent, and the gateway cannot read the requests of a batch made from an uploaded file, so it cannot tell whether they ask for a web search. Send the requests one by one, or the agent's owner turns Web search control off in the agent's Network settings.",
  };
}
