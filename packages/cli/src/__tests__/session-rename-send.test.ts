// TEST_OVERVIEW: `dam session rename` and `dam session send` carry an Agent's id and a session id to the server and nothing else that decides access. Without a session id, rename means the Session the command runs in, read from the variables its harness sets; send names that Session as the sender. A refusal of the server is printed in the server's words.
import { TRPCClientError } from "@trpc/client";
import { describe, expect, it, vi } from "vitest";
import type { AgentService } from "../modules/agent/index.js";
import type { AgentView } from "../modules/agent/domain/agent-view.js";
import { buildSessionRenameCommand } from "../modules/chat/commands/session-rename.js";
import { buildSessionSendCommand } from "../modules/chat/commands/session-send.js";
import {
  EXIT_INVALID_INPUT,
  EXIT_RUNTIME_FAILURE,
} from "../modules/shared/exit-codes.js";
import {
  captureCommandOutput,
  commandOutput,
  ok,
  okPreflightDeps,
  runCommand,
} from "./command-harness.js";

captureCommandOutput();

const BUILDER = "agent-00000000000000b1";
const agents = {
  list: async () =>
    ok([
      { id: BUILDER, name: "builder", channels: [] },
    ] as unknown as AgentView[]),
} as unknown as AgentService;

function server(env: NodeJS.ProcessEnv = {}) {
  const rename = vi.fn(
    async (input: { sessionId: string; title: string | null }) => ({
      sessionId: input.sessionId,
      title: input.title,
    }),
  );
  const sendMessage = vi.fn(async (input: { sessionId: string }) => ({
    queued: true,
    sessionId: input.sessionId,
    running: true,
    delivery:
      "joins the running turn at its next steer point, or starts the next turn if that one ends first",
  }));
  return {
    rename,
    sendMessage,
    deps: {
      ...okPreflightDeps(),
      createAgentService: () => agents,
      env: () => env,
      buildTrpc: () =>
        ({
          sessions: {
            rename: { mutate: rename },
            sendMessage: { mutate: sendMessage },
          },
        }) as never,
    },
  };
}

describe("dam session rename", () => {
  // TEST_SCENARIO: with no session id the command renames the Session it runs in, by the id its harness set, and sends the Agent's id and the title
  it("renames the calling Session when no id is given", async () => {
    const s = server({ PLATFORM_SESSION_ID: "sess-here" });
    const out = await runCommand(buildSessionRenameCommand(s.deps), [
      "builder",
      "--title",
      "Nightly report",
    ]);
    expect(s.rename).toHaveBeenCalledWith({
      agentId: BUILDER,
      sessionId: "sess-here",
      title: "Nightly report",
    });
    expect(out).toContain('Renamed session sess-here to "Nightly report"');
  });

  // TEST_SCENARIO: a session id given wins over the calling Session's, and --clear sends no title
  it("clears the title of the session named", async () => {
    const s = server({ PLATFORM_SESSION_ID: "sess-here" });
    await runCommand(buildSessionRenameCommand(s.deps), [
      "builder",
      "sess-other",
      "--clear",
    ]);
    expect(s.rename).toHaveBeenCalledWith({
      agentId: BUILDER,
      sessionId: "sess-other",
      title: null,
    });
  });

  // TEST_SCENARIO: no session id and no variable naming one, or both --title and --clear, stop before anything is sent
  it("stops without a session or with both --title and --clear", async () => {
    const s = server({});
    await runCommand(
      buildSessionRenameCommand(s.deps),
      ["builder", "--title", "x"],
      EXIT_INVALID_INPUT,
    );
    expect(commandOutput.stderr).toContain("name the session");
    await runCommand(
      buildSessionRenameCommand(s.deps),
      ["builder", "sess-1", "--title", "x", "--clear"],
      EXIT_INVALID_INPUT,
    );
    expect(s.rename).not.toHaveBeenCalled();
  });
});

describe("dam session send", () => {
  // TEST_SCENARIO: the message goes to the session named, with the calling Session as its sender, and the command says how it will be delivered
  it("sends from the calling Session into the session named", async () => {
    const s = server({ CLAUDE_CODE_SESSION_ID: "sess-here" });
    const out = await runCommand(buildSessionSendCommand(s.deps), [
      "builder",
      "sess-other",
      "the plan changed",
    ]);
    expect(s.sendMessage).toHaveBeenCalledWith({
      agentId: BUILDER,
      sessionId: "sess-other",
      text: "the plan changed",
      fromSessionId: "sess-here",
    });
    expect(out).toContain("joins the running turn");
  });

  // TEST_SCENARIO: with no calling Session the message is sent with no sender, and the server's refusal is printed in its words
  it("sends with no sender and prints a refusal", async () => {
    const s = server({});
    s.sendMessage.mockRejectedValueOnce(
      TRPCClientError.from({
        error: {
          code: -32003,
          message:
            "only the Agent itself sends a message from one of its sessions into another; prompt the session instead",
          data: { code: "FORBIDDEN" },
        },
      } as never),
    );
    await runCommand(
      buildSessionSendCommand(s.deps),
      ["builder", "sess-other", "hi"],
      EXIT_RUNTIME_FAILURE,
    );
    expect(s.sendMessage).toHaveBeenCalledWith({
      agentId: BUILDER,
      sessionId: "sess-other",
      text: "hi",
    });
    expect(commandOutput.stderr).toContain("only the Agent itself");
  });
});
