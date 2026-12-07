/**
 * TEST_OVERVIEW: When the Slack Socket Mode connection drops, the gateway
 * reconnects it itself. A reconnect that Slack refuses, such as
 * `apps.connections.open` answering `invalid_auth`, is logged and tried again
 * with a growing delay. It never becomes an unhandled rejection, which would
 * end the api-server process. Once Slack accepts the app token again, the
 * socket is back without a restart. With app-level token rotation on, every
 * connect asks for the app-level token again, because a rotating one is
 * replaced every hour and expires after twelve; with it off, every connect
 * sends the Helm value. These tests run the real Bolt App and
 * Socket Mode client against a local WebSocket server, with Slack's Web API
 * answered by a stubbed fetch.
 */
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocketServer } from "ws";
import { createBoltSlackGateway } from "../../modules/channels/infrastructure/bolt-slack-gateway.js";
import type { SlackGatewayHandlers } from "../../modules/channels/infrastructure/slack-gateway.js";
import { socketRefusalSummary } from "../../modules/channels/infrastructure/socket-mode-reconnect.js";
import type { SlackAppTokenSource } from "../../modules/channels/services/slack-app-token-source.js";

type OpenAnswer = "url" | "invalid_auth" | "provider-marker" | "unavailable";

let server: WebSocketServer;
let socketUrl: string;
let connections: number;
let openAnswers: OpenAnswer[];
let openCalls: number;
let openTokens: (string | undefined)[];
let appToken: string | null;
let unhandled: unknown[];
let logged: string[];
const onUnhandled = (reason: unknown) => unhandled.push(reason);

function slackAnswer(body: object): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function nextConnection(): Promise<void> {
  return new Promise((resolve) => server.once("connection", () => resolve()));
}

function createGateway(
  source: SlackAppTokenSource = {
    kind: "rotating",
    resolve: async () => appToken,
  },
) {
  return createBoltSlackGateway({
    resolveBotToken: async () => "xoxb-test",
    importHelmToken: async () => {},
    renewTokens: async () => {},
    forgetBotToken: () => {},
    helmBotToken: null,
    appToken: source,
    commandName: "/platform",
    onCredentialRejected: async () => {},
    companionAppIds: new Set<string>(),
  });
}

function dropEverySocket() {
  for (const client of server.clients) client.terminate();
}

async function dropAndAwaitReconnectTimer() {
  dropEverySocket();
  await vi.waitFor(
    () =>
      expect(logged).toContain(
        "[slack] Socket Mode disconnected, reconnecting\n",
      ),
    { interval: 5 },
  );
}

async function advanceUntil(done: () => boolean): Promise<number> {
  let elapsedMs = 0;
  while (!done()) {
    if (elapsedMs >= 120_000) throw new Error("condition never held");
    await vi.advanceTimersByTimeAsync(100);
    elapsedMs += 100;
    await new Promise((resolve) => setImmediate(resolve));
  }
  return elapsedMs;
}

beforeEach(async () => {
  connections = 0;
  openCalls = 0;
  openTokens = [];
  appToken = "xapp-test";
  openAnswers = [];
  unhandled = [];
  logged = [];
  vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    logged.push(String(chunk));
    return true;
  });
  process.on("unhandledRejection", onUnhandled);
  server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise<void>((resolve) => server.once("listening", resolve));
  socketUrl = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
  server.on("connection", (ws) => {
    connections += 1;
    ws.send(JSON.stringify({ type: "hello" }));
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: { headers?: Record<string, string> }) => {
      openCalls += 1;
      openTokens.push(init?.headers?.["Authorization"]);
      const answer = openAnswers.shift() ?? "url";
      if (answer === "url") return slackAnswer({ ok: true, url: socketUrl });
      if (answer === "unavailable")
        return new Response(JSON.stringify({ ok: false, error: answer }), {
          status: 503,
          headers: { "content-type": "application/json" },
        });
      return slackAnswer({ ok: false, error: answer });
    }),
  );
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  process.off("unhandledRejection", onUnhandled);
  dropEverySocket();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe("Slack Socket Mode reconnect", () => {
  /**
   * TEST_SCENARIO: The socket drops, and Slack refuses the app token on the
   * reconnect. This is the crash seen in production: the Socket Mode client's
   * own reconnect left the refusal unhandled. Now the refusal is handled, and
   * a later reconnect opens the socket again.
   */
  it("leaves no unhandled rejection when a reconnect is refused", async () => {
    const gateway = createGateway();
    await gateway.start({} as SlackGatewayHandlers);

    openAnswers = ["invalid_auth"];
    dropEverySocket();
    await advanceUntil(() => openCalls === 2 || unhandled.length > 0);
    await new Promise((resolve) => setImmediate(resolve));
    expect(unhandled).toEqual([]);

    await advanceUntil(() => connections === 2 || unhandled.length > 0);
    expect(unhandled).toEqual([]);
    expect(connections).toBe(2);
    await gateway.stop();
  });

  /**
   * TEST_SCENARIO: Slack refuses the app token twice on reconnect, as in a
   * short Slack auth outage. The first reconnect runs 1 s after the drop, each
   * refusal is retried after a longer delay, 5 s and then 15 s, and the third
   * reconnect opens the socket.
   */
  it("retries a reconnect refused with invalid_auth until Slack accepts it", async () => {
    const gateway = createGateway();
    expect(await gateway.start({} as SlackGatewayHandlers)).toBe(true);
    expect(connections).toBe(1);

    openAnswers = ["invalid_auth", "invalid_auth"];
    await dropAndAwaitReconnectTimer();

    expect(await advanceUntil(() => openCalls === 2)).toBe(1_000);
    expect(await advanceUntil(() => openCalls === 3)).toBe(5_000);
    expect(connections).toBe(1);

    const reconnected = nextConnection();
    expect(await advanceUntil(() => openCalls === 4)).toBe(15_000);
    await reconnected;

    expect(openCalls).toBe(4);
    expect(connections).toBe(2);
    expect(unhandled).toEqual([]);
    await gateway.stop();
  });

  /**
   * TEST_SCENARIO: Slack refuses the app token with a value of this platform's
   * own invention, so the retry says only that it failed and when it tries
   * again.
   */
  it("keeps Slack's own refusal value out of the retry line", async () => {
    const gateway = createGateway();
    expect(await gateway.start({} as SlackGatewayHandlers)).toBe(true);

    openAnswers = ["provider-marker"];
    await dropAndAwaitReconnectTimer();
    await advanceUntil(() => openCalls === 2);

    expect(logged.join("")).toContain("Socket Mode reconnect failed, retrying");
    expect(logged.join("")).not.toContain("provider-marker");
    await gateway.stop();
  });

  /**
   * TEST_SCENARIO: Slack turns the app token down, so the retry line names that
   * code and an operator knows a new token is what Slack waits for.
   */
  it("names a refused token by its code", async () => {
    const gateway = createGateway();
    expect(await gateway.start({} as SlackGatewayHandlers)).toBe(true);

    openAnswers = ["invalid_auth"];
    await dropAndAwaitReconnectTimer();
    await advanceUntil(() => openCalls === 2);

    expect(logged.join("")).toContain(
      "reconnect failed, retrying in 5s (invalid_auth)",
    );
    await gateway.stop();
  });

  /**
   * TEST_SCENARIO: a refusal is named by an auth code or an HTTP status only, so
   * a token that must be replaced reads apart from an outage that passes, and
   * nothing a failure says in its own words is repeated.
   */
  it("names an auth code or a status and no text", () => {
    expect(socketRefusalSummary({ data: { error: "invalid_auth" } })).toBe(
      " (invalid_auth)",
    );
    expect(socketRefusalSummary({ statusCode: 503 })).toBe(" (status 503)");
    expect(socketRefusalSummary({ data: { error: "provider-marker" } })).toBe(
      "",
    );
    expect(socketRefusalSummary(new Error("provider-marker"))).toBe("");
  });

  /**
   * TEST_SCENARIO: The gateway stops while a refused reconnect waits for its
   * next try. Nothing is tried after the stop, so a stopped gateway never
   * opens a socket again.
   */
  it("stops retrying once the gateway stops", async () => {
    const gateway = createGateway();
    await gateway.start({} as SlackGatewayHandlers);

    openAnswers = ["invalid_auth"];
    await dropAndAwaitReconnectTimer();
    await advanceUntil(() => openCalls === 2);

    await gateway.stop();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(openCalls).toBe(2);
    expect(connections).toBe(1);
    expect(unhandled).toEqual([]);
  });

  /**
   * TEST_SCENARIO: The app-level token is renewed while the socket is open,
   * as rotation does every hour. The next connect must use the new token, not
   * the one the socket was first opened with, or Slack refuses it once the old
   * one expires.
   */
  it("opens a reconnect with the app-level token current at that time", async () => {
    const gateway = createGateway();
    await gateway.start({} as SlackGatewayHandlers);

    appToken = "xoxe.xapp-renewed";
    const reconnected = nextConnection();
    await dropAndAwaitReconnectTimer();
    await advanceUntil(() => openCalls === 2);
    await reconnected;

    expect(openTokens).toEqual([
      "Bearer xapp-test",
      "Bearer xoxe.xapp-renewed",
    ]);
    await gateway.stop();
  });

  /**
   * TEST_SCENARIO: There is no app-level token to connect with, as when a
   * renewal failed and the token expired. Slack is not called, the reconnect
   * fails like a refused one and is tried again, and the socket comes back
   * once there is a token again.
   */
  it("retries a reconnect while there is no app-level token", async () => {
    const gateway = createGateway();
    await gateway.start({} as SlackGatewayHandlers);

    appToken = null;
    await dropAndAwaitReconnectTimer();
    await advanceUntil(() =>
      logged.some((line) => line.includes("Socket Mode reconnect failed")),
    );
    expect(openCalls).toBe(1);
    expect(unhandled).toEqual([]);

    appToken = "xapp-new";
    const reconnected = nextConnection();
    await advanceUntil(() => openCalls === 2);
    await reconnected;

    expect(openTokens.at(-1)).toBe("Bearer xapp-new");
    expect(connections).toBe(2);
    await gateway.stop();
  });

  /**
   * TEST_SCENARIO: App-level token rotation is off, as on an install that
   * rotates only bot tokens. The socket opens and reopens with the Helm
   * value itself, as before app-level rotation existed.
   */
  it("connects with the static Helm token when app-level rotation is off", async () => {
    const gateway = createGateway({ kind: "static", token: "xapp-static" });
    await gateway.start({} as SlackGatewayHandlers);

    const reconnected = nextConnection();
    await dropAndAwaitReconnectTimer();
    await advanceUntil(() => openCalls === 2);
    await reconnected;

    expect(openTokens).toEqual(["Bearer xapp-static", "Bearer xapp-static"]);
    await gateway.stop();
  });
});
