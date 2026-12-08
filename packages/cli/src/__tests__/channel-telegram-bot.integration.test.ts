// TEST_OVERVIEW: `dam channel telegram bot` tells an agent that has only the CLI which Telegram bot this install runs: its username and the `https://t.me/<username>` link a user opens to bind a chat, in the human table and under `--json`. Telegram off, or a bot whose username the server does not know, is said and exits 0, and `--json` gives null for both; the bot is not asked for when Telegram is off.
import { beforeEach, describe, expect, it } from "vitest";
import { ChannelType } from "api-server-api";
import { withFakeApiServer } from "./fake-api-server.js";
import { runDam } from "./run-dam.js";

interface Fixture {
  telegram: boolean;
  username: string | null;
}

describe("dam channel telegram bot (integration)", () => {
  let asked: string[];

  beforeEach(() => {
    asked = [];
  });

  function run(state: Fixture, args: string[] = []) {
    return withFakeApiServer(
      {
        ctx: {
          channels: {
            get available() {
              asked.push("available");
              return {
                [ChannelType.Slack]: true,
                [ChannelType.Telegram]: state.telegram,
              };
            },
            telegramBotUsername: () => {
              asked.push("telegramBot");
              return state.username;
            },
          },
        },
      },
      ({ env }) => runDam(["channel", "telegram", "bot", ...args], env),
    );
  }

  /** TEST_SCENARIO: Telegram is on and the bot has a username: the table
   * shows `@<username>` and its t.me link. */
  it("prints the bot's username and t.me link", async () => {
    const r = await run({ telegram: true, username: "dam_test_bot" });

    expect(r.exitCode, `stderr: ${r.stderr}`).toBe(0);
    expect(r.stderr).toBe("");
    expect(r.stdout).toBe(
      "USERNAME        LINK\n" + "@dam_test_bot   https://t.me/dam_test_bot\n",
    );
  });

  /** TEST_SCENARIO: The same under `--json`: enabled, the bare username and
   * the link. */
  it("emits { enabled, username, link } under --json", async () => {
    const r = await run({ telegram: true, username: "dam_test_bot" }, [
      "--json",
    ]);

    expect(r.exitCode, `stderr: ${r.stderr}`).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({
      enabled: true,
      username: "dam_test_bot",
      link: "https://t.me/dam_test_bot",
    });
  });

  /** TEST_SCENARIO: Telegram is off: the command says so on stderr, prints
   * nothing on stdout, exits 0, and never asks for the bot. */
  it("says Telegram is off and exits 0", async () => {
    const r = await run({ telegram: false, username: "stale_bot" });

    expect(r.exitCode).toBe(0);
    expect(r.stdout).toBe("");
    expect(r.stderr).toBe("Telegram is not enabled on this host.\n");
    expect(asked).toEqual(["available"]);
  });

  /** TEST_SCENARIO: Telegram is off under `--json`: enabled false, and null
   * for the username and the link. */
  it("gives nulls under --json when Telegram is off", async () => {
    const r = await run({ telegram: false, username: null }, ["--json"]);

    expect(r.exitCode, `stderr: ${r.stderr}`).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({
      enabled: false,
      username: null,
      link: null,
    });
  });

  /** TEST_SCENARIO: Telegram is on, but the bot has not told the server its
   * username: the command says so and exits 0; `--json` gives nulls. */
  it("says the username is not known yet, and exits 0", async () => {
    const human = await run({ telegram: true, username: null });
    expect(human.exitCode).toBe(0);
    expect(human.stdout).toBe("");
    expect(human.stderr).toBe(
      "Telegram is enabled, but the server does not know its bot's username yet.\n",
    );

    const json = await run({ telegram: true, username: null }, ["--json"]);
    expect(json.exitCode, `stderr: ${json.stderr}`).toBe(0);
    expect(JSON.parse(json.stdout)).toEqual({
      enabled: true,
      username: null,
      link: null,
    });
  });
});
