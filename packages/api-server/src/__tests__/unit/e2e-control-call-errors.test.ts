import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer } from "node:http";
import { WebSocketServer } from "ws";
import { TRPCClientError } from "@trpc/client";
import { TRPCError } from "@trpc/server";

const address = vi.hoisted(() => ({ port: 0 }));
vi.mock("../../modules/agents/infrastructure/k8s.js", () => ({
  agentServiceAddress: () => `127.0.0.1:${address.port}`,
}));

const { createE2eService } =
  await import("../../modules/e2e/services/e2e-service.js");

// TEST_OVERVIEW: an e2e control call goes to the mock agent through its runtime's ACP socket. When the call ends in the runtime, as when the runtime shuts down under a held request, the spec must read that the runtime went away, not the api-server's redacted "internal server error".

const closers: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

async function fakeRuntime(error: { code: number; message: string }) {
  const http = createServer();
  const wss = new WebSocketServer({ server: http });
  wss.on("connection", (ws) =>
    ws.on("message", (data) => {
      const { id } = JSON.parse(data.toString()) as { id: unknown };
      ws.send(JSON.stringify({ jsonrpc: "2.0", id, error }));
    }),
  );
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  address.port = (http.address() as { port: number }).port;
  closers.push(
    () =>
      new Promise<void>((r) => {
        http.closeAllConnections();
        wss.close(() => http.close(() => r()));
      }),
  );
}

function performFetchError(): Promise<unknown> {
  return createE2eService({ namespace: "agents" })
    .performFetch("agent-1", { url: "https://example.com/" })
    .then(
      () => expect.unreachable("the call succeeded"),
      (e: unknown) => e,
    );
}

describe("e2e control call errors", () => {
  // TEST_SCENARIO: the runtime answers a call it still held with -32000 "shutdown" when it shuts down; the error the api-server sends on keeps that word and names the runtime, under a code the api-server does not redact.
  it("passes the runtime's own error on as a bad gateway", async () => {
    await fakeRuntime({ code: -32000, message: "shutdown" });
    const err = await performFetchError();
    expect(err).toBeInstanceOf(TRPCError);
    expect((err as TRPCError).code).toBe("BAD_GATEWAY");
    expect((err as TRPCError).message).toBe(
      "agent agent-1's runtime ended the control call: shutdown",
    );
  });

  // TEST_SCENARIO: an error the mock agent's own tRPC router answers with is not the runtime's, so it stays the error it was.
  it("leaves the mock agent's own errors as they were", async () => {
    await fakeRuntime({ code: -32600, message: "bad input" });
    const err = await performFetchError();
    expect(err).toBeInstanceOf(TRPCClientError);
    expect((err as TRPCClientError<never>).message).toBe("bad input");
  });
});
