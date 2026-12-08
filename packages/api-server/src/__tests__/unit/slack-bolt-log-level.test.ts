/**
 * TEST_OVERVIEW: What the Slack gateway shows of its Bolt App. It opens the App
 * at INFO — the level Bolt passes to its own logger, to the WebClient the App
 * calls Slack through, and to the Socket Mode receiver — through a logger that
 * keeps the level and drops what the client wrote, and its last-resort error
 * handler writes a line of its own, naming the error rather than repeating what
 * Slack said it was.
 */
import { describe, expect, it, vi } from "vitest";

const { appOptions, errorHandlers } = vi.hoisted(() => ({
  appOptions: [] as Array<{ logLevel?: unknown; logger?: unknown }>,
  errorHandlers: [] as Array<(error: unknown) => Promise<void>>,
}));

vi.mock("@slack/bolt", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  App: class {
    client = {} as never;
    constructor(options: { logLevel?: unknown; logger?: unknown }) {
      appOptions.push(options);
    }
    event() {}
    command() {}
    view() {}
    action() {}
    error(handler: (error: unknown) => Promise<void>) {
      errorHandlers.push(handler);
    }
    async start() {}
    async stop() {}
  },
}));

import { LogLevel } from "@slack/bolt";
import { createBoltSlackGateway } from "../../modules/channels/infrastructure/bolt-slack-gateway.js";
import {
  fixedTextLogger,
  type SdkLogger,
} from "../../modules/channels/infrastructure/sdk-logs.js";
import type { SlackGatewayHandlers } from "../../modules/channels/infrastructure/slack-gateway.js";
import { configureLogger } from "../../core/logger.js";

const MARKER = "provider-marker";

async function started() {
  const gateway = createBoltSlackGateway({
    resolveBotToken: async () => "xoxb-test",
    importHelmToken: async () => {},
    renewTokens: async () => {},
    forgetBotToken: () => {},
    helmBotToken: null,
    appToken: { kind: "static", token: "xapp-test" },
    commandName: "/platform",
    onCredentialRejected: async () => {},
    companionAppIds: new Set<string>(),
  });
  expect(await gateway.start({} as SlackGatewayHandlers)).toBe(true);
  return {
    logger: appOptions.at(-1)?.logger as SdkLogger,
    receiver: (appOptions.at(-1) as { receiver?: { logger?: unknown } })
      .receiver,
    error: errorHandlers.at(-1)!,
  };
}

describe("Slack Bolt logging", () => {
  it("opens the App and its receiver at INFO", async () => {
    const { logger, receiver } = await started();

    expect(logger.getLevel()).toBe(LogLevel.INFO);
    expect(receiver?.logger).toBe(logger);
  });

  // TEST_SCENARIO: Bolt, its WebClient and the receiver hand their logger the error they were given, whose text carries Slack's refusal and the call's payload. What reaches the platform log is the level and a line of its own, and a line below INFO writes none.
  it("writes a fixed line for what the client logged", async () => {
    const { logger } = await started();
    const written: string[] = [];
    configureLogger({ level: "debug", write: (line) => written.push(line) });

    logger.debug(`A token is ${MARKER}`);
    logger.error(`An API error occurred: ${MARKER}`, { data: MARKER });

    const log = written.join("");
    expect(log).toContain("slack.sdk.error");
    expect(log).not.toContain("slack.sdk.debug");
    expect(log).not.toContain(MARKER);
  });

  // TEST_SCENARIO: the client logs a refusal it was given as an object, which carries a recognized code or a numeric status. The line keeps that, and nothing else the object holds.
  it("names a recognized code or status and no text", async () => {
    const { logger } = await started();
    const written: string[] = [];
    configureLogger({ level: "debug", write: (line) => written.push(line) });

    logger.warn("An API error occurred", {
      error: "provider-marker",
      data: { error: "channel_not_found" },
    });
    logger.warn("A transport error occurred", {
      status: 503,
      detail: "provider-marker",
    });
    logger.warn("An API error occurred", {
      data: { error: "provider-marker" },
    });

    const log = written.join("");
    expect(log).toContain('"code":"channel_not_found"');
    expect(log).toContain('"status":503');
    expect(log).not.toContain("provider-marker");
  });

  // TEST_SCENARIO: a client set to silent writes nothing at all, however loud the line it was handed.
  it("writes nothing at the silent level", async () => {
    const silent = fixedTextLogger("slack", { level: "silent" });
    const written: string[] = [];
    configureLogger({ level: "debug", write: (line) => written.push(line) });

    silent.error("provider-marker");
    silent.warn("provider-marker");

    expect(written.join("")).not.toContain("slack.sdk");
    expect(written.join("")).not.toContain("provider-marker");
  });

  // TEST_SCENARIO: Bolt hands its last-resort error handler the error itself, whose text can carry Slack's own refusal and the call's payload with it. The line names the error, and the code only when the gateway already acts on it.
  it("writes a fixed line for a Bolt error", async () => {
    const { error } = await started();
    const written: string[] = [];
    vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      written.push(String(chunk));
      return true;
    });
    const slackError = (code: string) =>
      Object.assign(new Error(`An API error occurred: ${code}`), {
        data: { error: code, ok: false },
      });

    await error(slackError(MARKER));
    await error(slackError("token_revoked"));

    const log = written.join("");
    expect(log).toContain("Bolt reported an error");
    expect(log).toContain("token_revoked");
    expect(log).not.toContain(MARKER);
    vi.restoreAllMocks();
  });
});
