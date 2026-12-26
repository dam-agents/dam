import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import type {
  ListedMcpTool,
  McpToolLister,
  McpToolListOutcome,
} from "../domain/tool-access.js";
import { toolArgumentsOf } from "../domain/tool-arguments.js";
import { outboundFetch } from "./outbound-fetch.js";
import { RefusedTarget } from "./refused-target.js";

const TIMEOUT_MS = 15_000;
const MAX_TOOLS = 1000;
const CLIENT_INFO = { name: "platform-tool-list", version: "1" };

function reasonOf(err: unknown, deadline: AbortSignal): string {
  if (deadline.aborted) return `timed out after ${TIMEOUT_MS / 1000} s`;
  if (err instanceof RefusedTarget) return err.message;
  if (err instanceof StreamableHTTPError && err.code !== undefined) {
    return err.code > 0
      ? `the server answered HTTP ${err.code}`
      : "the server answered in a form an MCP client cannot read";
  }
  if (err instanceof McpError) {
    return err.code === ErrorCode.RequestTimeout
      ? `timed out after ${TIMEOUT_MS / 1000} s`
      : `the server answered an MCP error (${err.code})`;
  }
  if (err instanceof TypeError) {
    const cause = (err as { cause?: { code?: unknown } }).cause?.code;
    return typeof cause === "string"
      ? `the server could not be reached (${cause})`
      : "the server could not be reached";
  }
  return "the tool list could not be read";
}

// UNIT_BOUNDARY_DESCRIPTION: reads the tool list of an MCP server from the api-server, as an MCP client, with the credential the caller hands over in `headers`. It pages through `nextCursor` up to 1000 tools and gives up after 15 s in all. A tool is `readOnly` only when the server sets `readOnlyHint` to true. Every request goes through the outbound target policy and refuses redirects. Every failure comes back as a short reason the owner can read, never as a throw.
export function createMcpToolLister(): McpToolLister {
  return {
    async list(url, headers): Promise<McpToolListOutcome> {
      const deadline = AbortSignal.timeout(TIMEOUT_MS);
      const transport = new StreamableHTTPClientTransport(url, {
        requestInit: { headers },
        fetch: (input, init) =>
          outboundFetch(input, {
            ...init,
            signal: init?.signal
              ? AbortSignal.any([init.signal, deadline])
              : deadline,
          }),
      });
      const client = new Client(CLIENT_INFO);
      const options = { signal: deadline, timeout: TIMEOUT_MS };
      try {
        await client.connect(transport, options);
        const tools: ListedMcpTool[] = [];
        let cursor: string | undefined;
        do {
          const page = await client.listTools(
            cursor === undefined ? {} : { cursor },
            options,
          );
          for (const tool of page.tools) {
            if (tools.length >= MAX_TOOLS) break;
            tools.push({
              name: tool.name,
              readOnly: tool.annotations?.readOnlyHint === true,
              arguments: toolArgumentsOf(tool.inputSchema),
            });
          }
          cursor = page.nextCursor;
        } while (cursor !== undefined && tools.length < MAX_TOOLS);
        return { ok: true, tools };
      } catch (err) {
        return { ok: false, reason: reasonOf(err, deadline) };
      } finally {
        await client.close().catch(() => {});
      }
    },
  };
}
