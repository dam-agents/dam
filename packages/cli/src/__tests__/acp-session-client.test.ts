import { SessionMode } from "api-server-api";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocketServer, type WebSocket } from "ws";

import { createAcpSessionClient } from "../modules/chat/infrastructure/acp-session-client.js";

describe("createAcpSessionClient", () => {
  let wss: WebSocketServer | undefined;

  afterEach(() => {
    wss?.close();
    wss = undefined;
  });

  // TEST_SCENARIO: `dam chat --resume` and `--continue` list Sessions over ACP before they open the terminal. When the server drops the ACP connection before it answers `initialize`, the list must fail at once. A request left pending forever let the event loop empty, and Node ended `dam chat` with "Detected unsettled top-level await" instead of an error.
  it.each([
    ["closes", (ws: WebSocket) => ws.close()],
    ["terminates", (ws: WebSocket) => ws.terminate()],
  ])("rejects when the server %s during initialize", async (_, drop) => {
    wss = new WebSocketServer({ port: 0 });
    wss.on("connection", (ws) => ws.on("message", () => drop(ws)));
    const { port } = wss.address() as { port: number };

    await expect(
      createAcpSessionClient({
        host: `http://127.0.0.1:${port}`,
        token: "t",
      }).list("agent"),
    ).rejects.toThrow("ACP connection closed");
  });

  // TEST_SCENARIO: `list` and `setMode` speak `initialize`, `session/list`, and `session/resume` over the shared ACP WebSocket connection and map listed sessions into SessionViews.
  it("lists sessions and switches session mode over JSON-RPC", async () => {
    const received: { method: string; params: unknown }[] = [];
    wss = new WebSocketServer({ port: 0 });
    wss.on("connection", (ws) => {
      ws.on("message", (raw) => {
        const frame = JSON.parse(String(raw)) as {
          id: number;
          method: string;
          params: unknown;
        };
        received.push({ method: frame.method, params: frame.params });
        const result =
          frame.method === "session/list"
            ? {
                sessions: [
                  {
                    sessionId: "s-1",
                    title: "Daily check",
                    updatedAt: "2026-10-29T09:00:00.000Z",
                    _meta: { platform: { mode: "chat", running: true } },
                  },
                ],
              }
            : {};
        ws.send(JSON.stringify({ jsonrpc: "2.0", id: frame.id, result }));
      });
    });
    const { port } = wss.address() as { port: number };
    const client = createAcpSessionClient({
      host: `http://127.0.0.1:${port}`,
      token: "t",
    });

    const sessions = await client.list("agent-1");
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({
      sessionId: "s-1",
      agentId: "agent-1",
      title: "Daily check",
      mode: SessionMode.Chat,
      running: true,
    });

    await client.setMode("agent-1", "s-1", SessionMode.Terminal);
    expect(received.map((m) => m.method)).toEqual([
      "initialize",
      "session/list",
      "initialize",
      "session/resume",
    ]);
    expect(received[3]?.params).toEqual({
      sessionId: "s-1",
      cwd: ".",
      mcpServers: [],
      _meta: { platform: { mode: SessionMode.Terminal } },
    });
  });

  // TEST_SCENARIO: When inactivity exceeds the deadline, the pending request rejects immediately with the timeout error even if the peer answers while the WebSocket close handshake is still in flight.
  it("rejects on inactivity timeout even if a reply arrives during close", async () => {
    wss = new WebSocketServer({ port: 0 });
    wss.on("connection", (ws, req) => {
      let listId: number | undefined;
      req.socket.prependListener("data", () => {
        if (listId === undefined || ws.readyState !== 1) return;
        const id = listId;
        listId = undefined;
        ws.send(
          JSON.stringify({ jsonrpc: "2.0", id, result: { sessions: [] } }),
        );
      });
      ws.on("message", (raw) => {
        const frame = JSON.parse(String(raw)) as { id: number; method: string };
        if (frame.method === "initialize") {
          ws.send(JSON.stringify({ jsonrpc: "2.0", id: frame.id, result: {} }));
        } else if (frame.method === "session/list") {
          listId = frame.id;
        }
      });
    });
    const { port } = wss.address() as { port: number };

    await expect(
      createAcpSessionClient({
        host: `http://127.0.0.1:${port}`,
        token: "t",
        timeoutMs: 40,
      }).list("agent-1"),
    ).rejects.toThrow("ACP connection timed out after 0.04s of inactivity");
  });

  // TEST_SCENARIO: A JSON-RPC response frame matching a pending request id must carry `jsonrpc: "2.0"`, exactly one of `result` or `error`, and a valid error object when `error` is present; otherwise it is malformed and must reject.
  it.each([
    ["neither result nor error", (id: number) => ({ jsonrpc: "2.0", id })],
    ["missing jsonrpc", (id: number) => ({ id, result: {} })],
    ["jsonrpc 1.0", (id: number) => ({ jsonrpc: "1.0", id, result: {} })],
    [
      "both result and error: null",
      (id: number) => ({ jsonrpc: "2.0", id, result: {}, error: null }),
    ],
    [
      "non-object error",
      (id: number) => ({ jsonrpc: "2.0", id, error: "boom" }),
    ],
    [
      "non-integer error code",
      (id: number) => ({
        jsonrpc: "2.0",
        id,
        error: { code: 1.5, message: "bad" },
      }),
    ],
    [
      "missing error message",
      (id: number) => ({ jsonrpc: "2.0", id, error: { code: -32000 } }),
    ],
  ])(
    "rejects on a malformed JSON-RPC response envelope (%s)",
    async (_, makeReply) => {
      wss = new WebSocketServer({ port: 0 });
      wss.on("connection", (ws) => {
        ws.on("message", (raw) => {
          const frame = JSON.parse(String(raw)) as { id: number };
          ws.send(JSON.stringify(makeReply(frame.id)));
        });
      });
      const { port } = wss.address() as { port: number };

      await expect(
        createAcpSessionClient({
          host: `http://127.0.0.1:${port}`,
          token: "t",
        }).list("agent-1"),
      ).rejects.toThrow("malformed JSON-RPC response");
    },
  );

  // TEST_SCENARIO: `session/list` replies whose `result` is null, missing `sessions`, or carrying a non-array `sessions` field must reject instead of silently reporting an empty session list.
  it.each([
    ["null result", null],
    ["missing sessions", {}],
    ["non-array sessions", { sessions: "invalid" }],
  ])("rejects on invalid session/list payload (%s)", async (_, badResult) => {
    wss = new WebSocketServer({ port: 0 });
    wss.on("connection", (ws) => {
      ws.on("message", (raw) => {
        const frame = JSON.parse(String(raw)) as { id: number; method: string };
        const result = frame.method === "initialize" ? {} : badResult;
        ws.send(JSON.stringify({ jsonrpc: "2.0", id: frame.id, result }));
      });
    });
    const { port } = wss.address() as { port: number };

    await expect(
      createAcpSessionClient({
        host: `http://127.0.0.1:${port}`,
        token: "t",
      }).list("agent-1"),
    ).rejects.toThrow("invalid session/list response");
  });
});
