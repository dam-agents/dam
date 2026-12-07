/**
 * TEST_OVERVIEW: What the Slack gateway writes about itself. It opens its Bolt
 * App at INFO — the level Bolt passes to its own logger, to the WebClient the
 * App calls Slack through, and to the Socket Mode receiver — and its
 * last-resort error handler writes a line of its own, naming the error rather
 * than repeating what Slack said it was.
 */
import { describe, expect, it, vi } from "vitest";

const { appOptions, errorHandlers } = vi.hoisted(() => ({
  appOptions: [] as Array<{ logLevel?: unknown }>,
  errorHandlers: [] as Array<(error: unknown) => Promise<void>>,
}));

vi.mock("@slack/bolt", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  App: class {
    client = {} as never;
    constructor(options: { logLevel?: unknown }) {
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
import type { SlackGatewayHandlers } from "../../modules/channels/infrastructure/slack-gateway.js";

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
  return errorHandlers.at(-1)!;
}

function capturedStderr() {
  const written: string[] = [];
  vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    written.push(String(chunk));
    return true;
  });
  return written;
}

describe("Slack Bolt logging", () => {
  it("opens the App at INFO", async () => {
    await started();
    expect(appOptions.at(-1)?.logLevel).toBe(LogLevel.INFO);
  });

  // TEST_SCENARIO: Bolt hands its last-resort error handler the error itself, whose text can carry Slack's own refusal and the call's payload with it. The line names the error, and the code only when the gateway already acts on it.
  it("writes a fixed line for a Bolt error", async () => {
    const handler = await started();
    const written = capturedStderr();
    const slackError = (error: string) =>
      Object.assign(
        new Error(`An API error occurred: ${error}`, { cause: MARKER }),
        {
          data: { error, ok: false },
        },
      );

    await handler(slackError(MARKER));
    await handler(slackError("token_revoked"));

    const log = written.join("");
    expect(log).toContain("Bolt reported an error");
    expect(log).toContain("token_revoked");
    expect(log).not.toContain(MARKER);
  });
});
