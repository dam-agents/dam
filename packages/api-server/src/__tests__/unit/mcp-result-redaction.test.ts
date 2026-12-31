import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { SatelliteView } from "api-server-api";
import {
  createMcpSession,
  mountMcpRoutes,
  type McpSessionDeps,
  type MountMcpDeps,
} from "../../apps/harness-api-server/mcp-endpoint.js";
import { redactToolResults } from "../../core/mcp-result-redaction.js";
import { json, textResult } from "../../core/mcp-tool-result.js";
import { noFileStreams } from "../helpers/workspace-files.js";

const redaction = vi.hoisted(() => ({ failing: false }));
const logged = vi.hoisted(() => [] as unknown[]);

vi.mock("api-server-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("api-server-api")>();
  return {
    ...actual,
    redactSensitive: (text: string) => {
      if (redaction.failing) throw new Error(`cannot scan: ${text}`);
      return actual.redactSensitive(text);
    },
  };
});

vi.mock("../../core/logger.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../core/logger.js")>();
  return {
    ...actual,
    getLogger: () =>
      new Proxy(
        {},
        {
          get:
            () =>
            (...args: unknown[]) =>
              void logged.push(args),
        },
      ),
  };
});

vi.mock("../../core/agent-service-client.js", () => ({
  agentServiceClient: () => ({
    sessions: { byRef: { query: async () => ({ sessionId: "s-web" }) } },
  }),
}));

vi.mock("../../core/security-log.js", () => ({ securityLog: () => {} }));

/**
 * TEST_OVERVIEW: What the platform MCP server hands back to an agent. Every
 * tool result passes one redaction step on its way out, so a phone number, a
 * social security number or a secret that a tool returns reaches the agent as
 * a placeholder, in a JSON response and in an event stream alike. An email
 * address stays, as it does in a prompt. A result that is a JSON document stays
 * a JSON document. An image and every response that is not a tool result pass
 * as they are. When the scan fails, the agent gets a generic tool error and
 * never the original. The ids the platform tools return are not touched.
 */

const PHONE = "415-555-0100";
const SSN = "123-45-6789";
const EMAIL = "ann@example.com";
const LEAKY = `Call ann on ${PHONE}, SSN ${SSN}, mail ${EMAIL}`;
const CLEAN = `Call ann on [a phone number], SSN [a social security number], mail ${EMAIL}`;

const MCP_HEADERS = {
  "Content-Type": "application/json",
  Accept: "application/json, text/event-stream",
};

async function bodyOf(res: Response) {
  const text = await res.text();
  const line = text.split("\n").find((l) => l.startsWith("data:"));
  return JSON.parse(line ? line.slice(5) : text);
}

async function call(
  transport: WebStandardStreamableHTTPServerTransport,
  method: string,
  params: unknown,
) {
  const res = await transport.handleRequest(
    new Request("http://mcp/", {
      method: "POST",
      headers: MCP_HEADERS,
      body: JSON.stringify({ jsonrpc: "2.0", id: 7, method, params }),
    }),
  );
  return bodyOf(res);
}

function probe(enableJsonResponse: boolean) {
  const server = new McpServer({ name: "probe", version: "1" });
  const tool = (name: string, result: Record<string, unknown>) =>
    server.registerTool(name, { description: `Call ${PHONE}` }, async () => ({
      content: [],
      ...result,
    }));
  tool("plain", textResult(LEAKY));
  tool(
    "listing",
    json({
      results: [{ title: `Ann ${PHONE}`, snippet: `SSN ${SSN} ${EMAIL}` }],
      count: 1,
    }),
  );
  tool(
    "compact",
    textResult(
      JSON.stringify({
        password: "hunter2abc",
        card: 4111111111111111,
        ssn: 123456789,
        sequence: 7,
        sentAt: 1735582854509,
        note: `call ${PHONE}`,
      }),
    ),
  );
  tool("picture", {
    content: [
      { type: "text", text: `phone ${PHONE}` },
      { type: "image", data: "AAAA", mimeType: "image/png" },
    ],
  });
  server.registerTool(
    "structured",
    { outputSchema: { note: z.string() } },
    async () => ({
      content: [{ type: "text", text: "ok" }],
      structuredContent: { note: `call ${PHONE}` },
    }),
  );
  server.registerTool("failing", {}, async () => {
    throw new Error(`lookup of ${PHONE} failed`);
  });
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse,
  });
  const connected = server.connect(transport).then(() => {
    redactToolResults(transport);
  });
  return {
    rpc: async (method: string, params: unknown) => {
      await connected;
      return call(transport, method, params);
    },
    tool: async (name: string) => {
      await connected;
      return call(transport, "tools/call", { name, arguments: {} });
    },
  };
}

beforeEach(() => {
  redaction.failing = false;
  logged.length = 0;
});

describe.each([
  ["a JSON response", true],
  ["an event stream", false],
])("a tool result sent as %s", (_mode, enableJsonResponse) => {
  // TEST_SCENARIO: a tool returns a phone number, a social security number and an email address in one text. The agent gets placeholders for the first two and the address as it was.
  it("replaces a phone number and a social security number and keeps an email address", async () => {
    const reply = await probe(enableJsonResponse).tool("plain");

    expect(reply.result.content).toEqual([{ type: "text", text: CLEAN }]);
    expect(reply.result.isError).toBeUndefined();
  });

  // TEST_SCENARIO: `json()` writes an indented document. After redaction the text still parses, keeps its indent and its keys, and only the values changed.
  it("keeps a json() result valid JSON with the same shape", async () => {
    const reply = await probe(enableJsonResponse).tool("listing");

    const text = reply.result.content[0].text as string;
    expect(JSON.parse(text)).toEqual({
      results: [
        {
          title: "Ann [a phone number]",
          snippet: `SSN [a social security number] ${EMAIL}`,
        },
      ],
      count: 1,
    });
    expect(text).toBe(JSON.stringify(JSON.parse(text), null, 2));
  });

  // TEST_SCENARIO: a compact document whose plain-text redaction would break it, here a card number and a social security number written as JSON numbers, is redacted value by value instead. The password is still found by its key, each number that is personal data becomes a placeholder string, the numbers that are not (a job number, a time in milliseconds) stay numbers, and the text parses.
  it("redacts the values of a document that plain redaction would break", async () => {
    const reply = await probe(enableJsonResponse).tool("compact");

    expect(JSON.parse(reply.result.content[0].text)).toEqual({
      password: "[a password]",
      card: "[a payment card number]",
      ssn: "[a social security number]",
      sequence: 7,
      sentAt: 1735582854509,
      note: "call [a phone number]",
    });
  });

  // TEST_SCENARIO: an image block passes as it is, and the text block beside it is redacted.
  it("passes an image block and redacts the text beside it", async () => {
    const reply = await probe(enableJsonResponse).tool("picture");

    expect(reply.result.content).toEqual([
      { type: "text", text: "phone [a phone number]" },
      { type: "image", data: "AAAA", mimeType: "image/png" },
    ]);
  });

  // TEST_SCENARIO: a tool with an output schema returns `structuredContent`; its strings are redacted too.
  it("redacts the strings under structuredContent", async () => {
    const reply = await probe(enableJsonResponse).tool("structured");

    expect(reply.result.structuredContent).toEqual({
      note: "call [a phone number]",
    });
  });

  // TEST_SCENARIO: a tool that throws answers with an error result whose text may name what it was handling; that text is redacted like any result.
  it("redacts the text of an error result", async () => {
    const reply = await probe(enableJsonResponse).tool("failing");

    expect(reply.result.isError).toBe(true);
    expect(JSON.stringify(reply)).not.toContain(PHONE);
    expect(reply.result.content[0].text).toContain("[a phone number]");
  });

  // TEST_SCENARIO: the tool list is not a tool result. A description keeps what the platform wrote, and the server's own response is not touched.
  it("passes a response that is not a tool result", async () => {
    const listed = await probe(enableJsonResponse).rpc("tools/list", {});

    expect(
      listed.result.tools.find((t: { name: string }) => t.name === "plain")
        .description,
    ).toBe(`Call ${PHONE}`);
  });

  // TEST_SCENARIO: when the scan fails, the original must not reach the agent. The caller gets a tool error with a generic text and the id of its own request, and the log holds the request id and no part of the text.
  it("answers with a generic tool error when the scan fails", async () => {
    const t = probe(enableJsonResponse);
    redaction.failing = true;

    const reply = await t.tool("plain");

    expect(reply.id).toBe(7);
    expect(reply.result.isError).toBe(true);
    expect(reply.result.content).toEqual([
      {
        type: "text",
        text: "This result could not be checked for sensitive data, so it was not returned. Try again, or tell your owner if it keeps happening.",
      },
    ]);
    expect(JSON.stringify(reply)).not.toContain(PHONE);
    expect(logged.length).toBeGreaterThan(0);
    expect(JSON.stringify(logged)).not.toContain(PHONE);
    expect(JSON.stringify(logged)).not.toContain(SSN);
  });
});

describe("a message that is not a tool result", () => {
  function fake() {
    const sent: unknown[] = [];
    const transport = {
      send: async (message: unknown) => void sent.push(message),
    } as unknown as WebStandardStreamableHTTPServerTransport;
    redactToolResults(transport);
    return { transport, sent };
  }

  // TEST_SCENARIO: an error response carries a message that can name what the agent asked for; the message is redacted and its code and id are kept.
  it("redacts the message of an error response", async () => {
    const { transport, sent } = fake();

    await transport.send({
      jsonrpc: "2.0",
      id: 4,
      error: { code: -32602, message: `no such thing ${PHONE}` },
    });

    expect(sent).toEqual([
      {
        jsonrpc: "2.0",
        id: 4,
        error: { code: -32602, message: "no such thing [a phone number]" },
      },
    ]);
  });

  // TEST_SCENARIO: when the scan fails on an error response, the agent gets an error with a generic message, the same code and the same id, and not the original.
  it("replaces an error response with a generic one when the scan fails", async () => {
    const { transport, sent } = fake();
    redaction.failing = true;

    await transport.send({
      jsonrpc: "2.0",
      id: 4,
      error: { code: -32602, message: `no such thing ${PHONE}` },
    });

    expect(sent).toEqual([
      {
        jsonrpc: "2.0",
        id: 4,
        error: {
          code: -32602,
          message:
            "This result could not be checked for sensitive data, so it was not returned. Try again, or tell your owner if it keeps happening.",
        },
      },
    ]);
  });

  // TEST_SCENARIO: a notification, such as the progress of a long web search, is sent as it is.
  it("sends a notification as it is", async () => {
    const { transport, sent } = fake();
    const progress = {
      jsonrpc: "2.0" as const,
      method: "notifications/progress",
      params: { progressToken: "t", progress: 1, message: PHONE },
    };

    await transport.send(progress);

    expect(sent).toEqual([progress]);
  });
});

describe("the platform tools' results", () => {
  const view: SatelliteView = {
    name: "gpu-box",
    kind: "tools",
    filesWritable: false,
    description: null,
    host: null,
    online: true,
    draining: false,
    lastSeenAt: null,
    tools: [{ name: "plot", inputSchema: { type: "object" } }],
    maxConcurrent: 16,
    activeJobs: 0,
    grantedAgentIds: [],
  };

  async function platform(patch: {
    channelManager?: Record<string, unknown>;
    webSearch?: unknown;
    satelliteOutput?: string;
  }) {
    const session = createMcpSession("agent-1", {
      owner: "owner-1",
      sessionRef: "ref-1",
      channelManager: patch.channelManager ?? {},
      namespace: "platform",
      fileStreams: noFileStreams(),
      artifactLibrary: {},
      agentHome: "/home/agent",
      readsChannelHistory: false,
      webSearch: patch.webSearch ?? null,
      satellites: {
        ops: {
          read: async () => ({
            ref: "gpu-box#7",
            status: "done",
            isError: false,
            exitCode: 0,
            output: patch.satelliteOutput ?? "",
            outputPath: null,
            truncated: false,
            reason: null,
            images: [],
          }),
        },
        granted: [view],
        waitDeadlineMs: 1000,
      },
    } as unknown as McpSessionDeps);
    await session.server.connect(session.transport);
    redactToolResults(session.transport);
    return (name: string, args: Record<string, unknown> = {}) =>
      call(session.transport, "tools/call", { name, arguments: args });
  }

  // TEST_SCENARIO: the platform's search returns its results with `json()`. A phone number in a snippet is redacted, an email stays, and the agent can still parse the results.
  it("redacts a web search result and keeps it valid JSON", async () => {
    const reply = await (
      await platform({
        webSearch: {
          search: async () => ({
            kind: "results",
            results: [
              {
                title: "Contact",
                url: "https://example.com/c",
                snippet: `Call ${PHONE} or write ${EMAIL}`,
              },
            ],
          }),
        },
      })
    )("web_search", { query: "contact" });

    expect(JSON.parse(reply.result.content[0].text)).toEqual({
      results: [
        {
          title: "Contact",
          url: "https://example.com/c",
          snippet: `Call [a phone number] or write ${EMAIL}`,
        },
      ],
    });
  });

  // TEST_SCENARIO: a Satellite's output is text from another machine, written into the JSON of a job outcome. The social security number in it is redacted, the job's reference and number are not.
  it("redacts a Satellite job outcome and keeps its reference", async () => {
    const reply = await (
      await platform({ satelliteOutput: `row: ${SSN}` })
    )("gpu_box__get", { job: 7 });

    expect(JSON.parse(reply.result.content[0].text)).toMatchObject({
      ref: "gpu-box#7",
      output: "row: [a social security number]",
    });
  });

  // TEST_SCENARIO: a thread tool lists the threads a Session follows; the first line of a thread is a person's text.
  it("redacts the first line of a thread a Session follows", async () => {
    const reply = await (
      await platform({
        channelManager: {
          listThreads: async () => ({
            threads: [
              {
                conversationId: "C024BE91L",
                threadTs: "1700000000.000100",
                firstLine: `Call me on ${PHONE}`,
                startedAt: "2026-12-30T18:20:54.509Z",
              },
            ],
          }),
        },
      })
    )("list_threads", { channel: "slack" });

    expect(JSON.parse(reply.result.content[0].text)).toEqual({
      threads: [
        {
          chatId: "C024BE91L",
          threadTs: "1700000000.000100",
          firstLine: "Call me on [a phone number]",
          startedAt: "2026-12-30T18:20:54.509Z",
        },
      ],
    });
  });

  // TEST_SCENARIO: a channel tool returns the messages of a thread. The text of a message is redacted, and the ids the agent passes back to the next call, the thread's ts, the conversation and the cursor, are left as they are.
  it("redacts a thread read and leaves its ids alone", async () => {
    const reply = await (
      await platform({
        channelManager: {
          readThread: async () => ({
            messages: [
              `U999 [Wed 2026-09-17 09:12 UTC, ts 1700000000.123456]: my ssn is ${SSN}, mail ${EMAIL}`,
            ],
            conversationId: "C024BE91L",
            threadTs: "1700000000.000100",
            hasMore: true,
            cursor: "1700000000.000100:1700000000.123456",
          }),
        },
      })
    )("read_thread", { channel: "slack", threadTs: "1700000000.000100" });

    expect(JSON.parse(reply.result.content[0].text)).toEqual({
      messages: [
        `U999 [Wed 2026-09-17 09:12 UTC, ts 1700000000.123456]: my ssn is [a social security number], mail ${EMAIL}`,
      ],
      conversationId: "C024BE91L",
      threadTs: "1700000000.000100",
      hasMore: true,
      cursor: "1700000000.000100:1700000000.123456",
    });
  });

  // TEST_SCENARIO: a channel tool that looks people up returns a profile with an email and a phone number. The email stays and the phone is redacted.
  it("keeps the email of a user lookup and redacts its phone", async () => {
    const reply = await (
      await platform({
        channelManager: {
          describeUsers: async () => ({
            users: [{ id: "U024BE7LH", email: EMAIL, statusText: PHONE }],
          }),
        },
      })
    )("describe_channel_users", { channel: "slack", userIds: ["U024BE7LH"] });

    expect(JSON.parse(reply.result.content[0].text)).toEqual({
      users: [
        { id: "U024BE7LH", email: EMAIL, statusText: "[a phone number]" },
      ],
    });
  });

  // TEST_SCENARIO: an inline tool of the endpoint, here the list of conversations, redacts a title with a phone number in it and keeps the conversation id the agent posts to.
  it("redacts a conversation title and keeps its id", async () => {
    const reply = await (
      await platform({
        channelManager: {
          listConversations: async () => [
            { id: "C024BE91L", title: `Hotline ${PHONE}` },
          ],
        },
      })
    )("describe_channel", { channel: "slack" });

    expect(JSON.parse(reply.result.content[0].text)).toEqual({
      chats: [{ id: "C024BE91L", title: "Hotline [a phone number]" }],
    });
  });

  // TEST_SCENARIO: the ids the platform tools return are Slack timestamps, conversation, user and file ids, a message link whose last part is 16 digits, Telegram chat ids and Satellite job references. None is changed, so an agent can pass each back. The one shape a tool cannot carry is a 16-digit number that passes the card check, and no platform tool returns one.
  it("leaves every id a platform tool returns as it is, and redacts a card-shaped number", async () => {
    const ids = {
      link: "https://acme.slack.com/archives/C024BE91L/p1700000000123456",
      conversationId: "C024BE91L",
      messageTs: "1700000000.123456",
      telegramChat: "-1001234567890123",
      fileId: "F07ABCDEF12",
      ref: "gpu-box#7",
      sequence: 7,
    };
    const call_ = await platform({
      channelManager: {
        getMessageLink: async () => ids,
      },
    });

    const kept = await call_("get_message_link", {
      channel: "slack",
      messageTs: "1700000000.123456",
    });
    const lookalike = await platform({
      channelManager: {
        getMessageLink: async () => ({ link: "4111111111111111" }),
      },
    }).then((c) =>
      c("get_message_link", { channel: "slack", messageTs: "1.1" }),
    );

    expect(JSON.parse(kept.result.content[0].text)).toEqual(ids);
    expect(JSON.parse(lookalike.result.content[0].text)).toEqual({
      link: "[a payment card number]",
    });
  });
});

describe("the platform MCP route", () => {
  // TEST_SCENARIO: the redaction is applied by the mounted route itself, not only by the wrapper: a tool called through the route answers with the placeholder and the id of the request.
  it("redacts a tool result served through the mounted route", async () => {
    const app = new Hono();
    mountMcpRoutes(app, {
      channelManager: {
        supportsUserLookup: async () => false,
        supportsMessageReactions: async () => false,
        listConversations: async () => [
          { id: "C024BE91L", title: `Hotline ${PHONE}` },
        ],
      },
      readAgent: async () => ({
        metadata: {
          labels: { "agent-platform.ai/owner": "owner-1" },
          uid: "u",
        },
        spec: {},
      }),
      namespace: "platform",
      fileStreams: noFileStreams(),
      artifactLibraryFor: () => ({}),
      readsChannelHistory: async () => false,
      satelliteOps: { granted: async () => [] },
      satelliteMounts: {
        filesFor: async () => [],
        isPresent: async () => false,
      },
      satelliteWaitDeadlineMs: 240_000,
    } as unknown as MountMcpDeps);

    const res = await app.request("http://harness/api/agents/agent-1/mcp", {
      method: "POST",
      headers: MCP_HEADERS,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "describe_channel", arguments: { channel: "slack" } },
      }),
    });
    const reply = await bodyOf(res);

    expect(reply.id).toBe(3);
    expect(JSON.parse(reply.result.content[0].text)).toEqual({
      chats: [{ id: "C024BE91L", title: "Hotline [a phone number]" }],
    });
  });
});
