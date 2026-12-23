import { type SensitiveDataKind, sensitiveKindsPhrase } from "api-server-api";

export const SYNTHETIC_SESSION_PREFIX = "_egress:";

export function syntheticSessionId(approvalId: string): string {
  return `${SYNTHETIC_SESSION_PREFIX}${approvalId}`;
}

/* UNIT_BOUNDARY_DESCRIPTION: a prompt's title when the owner answers for a sub-agent and the parent it names. */
const askedForBoth = (title: string, parentAgentId: string | null) =>
  parentAgentId === null ? title : `For this agent and its parent: ${title}`;

export interface SynthFrameInput {
  approvalId: string;
  host: string;
  port: number | undefined;
  method: string;
  path: string;
  parentAgentId: string | null;
}

export function buildExtAuthzSynthFrame(input: SynthFrameInput): string {
  return JSON.stringify({
    jsonrpc: "2.0",
    id: input.approvalId,
    method: "session/request_permission",
    params: {
      sessionId: syntheticSessionId(input.approvalId),
      options: [
        { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
        {
          optionId: "allow_always",
          name: "Allow permanently",
          kind: "allow_always",
        },
        {
          optionId: "reject_always",
          name: "Deny forever",
          kind: "reject_always",
        },
      ],
      toolCall: {
        toolCallId: syntheticSessionId(input.approvalId),
        kind: "other",
        status: "pending",
        title: askedForBoth(
          `${input.method} ${input.host}${input.port ? `:${input.port}` : ""}${input.path}`,
          input.parentAgentId,
        ),
        rawInput: {
          approvalId: input.approvalId,
          host: input.host,
          port: input.port,
          method: input.method,
          path: input.path,
        },
      },
    },
  });
}

// UNIT_BOUNDARY_DESCRIPTION: the in-session prompt of a held web search, for attached ACP clients such as the CLI: the same permission request a held network request raises, titled with the query, or with the model choosing it. A search whose query was flagged as holding personal data or a secret names the kinds found in its title and offers the once options only, since no rule answers such a search.
export function buildWebSearchSynthFrame(input: {
  approvalId: string;
  query: string | null;
  flagged: readonly SensitiveDataKind[] | null;
  parentAgentId: string | null;
}): string {
  const query = input.query ?? "the model chooses the query";
  return JSON.stringify({
    jsonrpc: "2.0",
    id: input.approvalId,
    method: "session/request_permission",
    params: {
      sessionId: syntheticSessionId(input.approvalId),
      options: input.flagged
        ? [
            { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
            { optionId: "reject_once", name: "Deny once", kind: "reject_once" },
          ]
        : [
            { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
            {
              optionId: "allow_always",
              name: "Always allow web search",
              kind: "allow_always",
            },
            {
              optionId: "reject_always",
              name: "Always deny web search",
              kind: "reject_always",
            },
          ],
      toolCall: {
        toolCallId: syntheticSessionId(input.approvalId),
        kind: "search",
        status: "pending",
        title: askedForBoth(
          input.flagged
            ? `Web search that looks like it holds ${sensitiveKindsPhrase(input.flagged)}: ${query}`
            : `Web search: ${query}`,
          input.parentAgentId,
        ),
        rawInput: {
          approvalId: input.approvalId,
          kind: "web_search",
          query: input.query,
        },
      },
    },
  });
}

// UNIT_BOUNDARY_DESCRIPTION: the in-session prompt of a held MCP tool call, for attached ACP clients such as the CLI: the same permission request a held network request raises, titled with the tool and the Connection, with once options only, since a tool-call approval is never remembered.
export function buildMcpToolCallSynthFrame(input: {
  approvalId: string;
  connectionId: string;
  connectionName: string;
  tool: string;
}): string {
  return JSON.stringify({
    jsonrpc: "2.0",
    id: input.approvalId,
    method: "session/request_permission",
    params: {
      sessionId: syntheticSessionId(input.approvalId),
      options: [
        { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
        { optionId: "reject_once", name: "Deny once", kind: "reject_once" },
      ],
      toolCall: {
        toolCallId: syntheticSessionId(input.approvalId),
        kind: "other",
        status: "pending",
        title: `${input.tool} on ${input.connectionName}`,
        rawInput: {
          approvalId: input.approvalId,
          connectionId: input.connectionId,
          tool: input.tool,
        },
      },
    },
  });
}

const INJECT_CHANNEL_PREFIX = "inject:";
export const injectChannelOf = (agentId: string): string =>
  `${INJECT_CHANNEL_PREFIX}${agentId}`;
